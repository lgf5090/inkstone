import {
  EXPORT_TTL_MS,
  MAX_EXPORT_BYTES,
} from '@shared/development/database/types'
import type { DatabaseExportFile, ExportFormat } from '@shared/development/database/types'
import { utf8ByteLength } from '@shared/text-utils'
import type { Env } from '../../env'
import { ApiError, errorLogContext } from '../../lib/errors'
import {
  deleteExports,
  listExpiredExports,
  listExports,
} from './store'

export const EXPORT_CONTENT_TYPES: Record<ExportFormat, string> = {
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
  sql: 'application/sql; charset=utf-8',
}

export const EXPORT_EXTENSIONS: Record<ExportFormat, string> = {
  txt: 'txt',
  csv: 'csv',
  json: 'json',
  sql: 'sql',
}

export interface ExportWrite {
  userId: string
  id: string
  format: ExportFormat
  content: string
}

export interface ExportWritten {
  key: string
  size: number
}

export interface ExportCleanupResult {
  deleted: number
  failed: number
}

const EXPORT_DELETE_BATCH_SIZE = 100

function fileBucket(env: Env): R2Bucket {
  if (!env.FILES) {
    throw new ApiError(503, 'storage_unavailable', 'File storage is not configured on this deployment')
  }
  return env.FILES
}

function assertOwner(userId: string): void {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId)) {
    throw ApiError.badRequest('The export owner is not a valid account id')
  }
}

export function exportKey(format: ExportFormat, userId: string, fileId: string): string {
  return `development/database/${format}/${userId}/${fileId}.${EXPORT_EXTENSIONS[format]}`
}

export function exportFileView(
  id: string,
  filename: string,
  format: ExportFormat,
  size: number,
  createdAt: number,
): DatabaseExportFile {
  return {
    id,
    filename,
    format,
    size,
    url: `/api/development/database/exports/${id}`,
    createdAt,
  }
}

export function assertExportSize(size: number): void {
  if (size > MAX_EXPORT_BYTES) {
    throw ApiError.tooLarge(`Exports are limited to ${MAX_EXPORT_BYTES / (1024 * 1024)} MB`)
  }
}

export async function putExport(env: Env, write: ExportWrite): Promise<ExportWritten> {
  const bucket = fileBucket(env)
  assertOwner(write.userId)
  const size = utf8ByteLength(write.content)
  assertExportSize(size)
  const key = exportKey(write.format, write.userId, write.id)
  await bucket.put(key, write.content, {
    httpMetadata: { contentType: EXPORT_CONTENT_TYPES[write.format] },
  })
  return { key, size }
}

export async function readExportObject(env: Env, key: string): Promise<R2ObjectBody> {
  const bucket = fileBucket(env)
  const object = await bucket.get(key)
  if (!object) throw ApiError.notFound('Export file not found')
  return object
}

export async function deleteExportObject(env: Env, key: string): Promise<void> {
  await fileBucket(env).delete(key)
}

export async function deleteExportObjectBestEffort(env: Env, key: string): Promise<void> {
  if (!env.FILES) return
  try {
    await env.FILES.delete(key)
  } catch (error) {
    console.warn('[inkstone] Removing an orphaned development database export failed:', error)
  }
}

/**
 * Remove expired export objects in bounded batches, then remove only the metadata whose whole R2 batch
 * succeeded. A rejected batch stays eligible for the next call; deleting an already-missing R2 object is
 * safe, so a metadata-write failure can also be retried without losing the record prematurely.
 *
 * Export routes invoke this lazily. R2 has no automatic object TTL, and the Worker cron entry is not wired
 * to this per-user sweep here: without route activity, expired objects and their rows remain until a
 * maintenance caller invokes the cleanup for the owning users.
 */
export async function cleanupExpiredExports(
  env: Env,
  db: D1Database,
  userId: string,
): Promise<ExportCleanupResult> {
  const bucket = fileBucket(env)
  const cutoff = Date.now() - EXPORT_TTL_MS
  const expired = await listExpiredExports(db, userId, cutoff)
  const result: ExportCleanupResult = { deleted: 0, failed: 0 }
  for (let offset = 0; offset < expired.length; offset += EXPORT_DELETE_BATCH_SIZE) {
    const batch = expired.slice(offset, offset + EXPORT_DELETE_BATCH_SIZE)
    try {
      await bucket.delete(batch.map((record) => record.r2Key))
      result.deleted += await deleteExports(
        db,
        userId,
        batch.map((record) => record.id),
      )
    } catch (error) {
      result.failed += batch.length
      console.warn('[inkstone] Cleaning up expired development database exports failed:', {
        userId,
        count: batch.length,
        error: errorLogContext(error),
      })
    }
  }
  return result
}

export async function cleanupAllExpiredExports(env: Env): Promise<number> {
  if (!env.FILES) return 0
  const cutoff = Date.now() - EXPORT_TTL_MS
  const result = await env.DB
    .prepare('SELECT DISTINCT user_id FROM development_database_exports WHERE created_at < ?1 LIMIT 100')
    .bind(cutoff)
    .all<{ user_id: string }>()
  let deleted = 0
  for (const row of result.results ?? []) {
    const cleaned = await cleanupExpiredExports(env, env.DB, row.user_id)
    deleted += cleaned.deleted
  }
  return deleted
}

export async function clearExports(env: Env, db: D1Database, userId: string): Promise<number> {
  const bucket = fileBucket(env)
  const records = await listExports(db, userId, 200)
  let deleted = 0
  for (let offset = 0; offset < records.length; offset += EXPORT_DELETE_BATCH_SIZE) {
    const batch = records.slice(offset, offset + EXPORT_DELETE_BATCH_SIZE)
    await bucket.delete(batch.map((record) => record.r2Key))
    deleted += await deleteExports(
      db,
      userId,
      batch.map((record) => record.id),
    )
  }
  return deleted
}

function sanitizeFilename(filename: string): string {
  const cleaned = filename
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/["\\/]/g, '_')
    .trim()
  return cleaned || 'export'
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

export function exportContentDisposition(filename: string): string {
  const safe = sanitizeFilename(filename)
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(safe)}`
}
