/** Memo import JSON field readers and small value helpers. */
import { isMemoExportEntryPath, isMemoExportTimestamp, isMemoExportUid } from '@shared/memos/export'
import { isValidId } from '../lib/id'
import { LOOKUP_CHUNK, MemoImportError } from './memo-import-types'
import type { AttachmentRowInfo, ImportedMemo, MemoRowInfo } from './memo-import-types'
export function objectAt(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid(`${path} must be an object`)
  }
  return value as Record<string, unknown>
}

export function optionalArrayAt(
  record: Record<string, unknown>,
  key: string,
  path: string,
): unknown[] | null {
  const value = record[key]
  if (value === undefined) return null
  if (!Array.isArray(value)) throw invalid(`${path} must be an array`)
  return value
}

export function stringAt(record: Record<string, unknown>, key: string, path: string): string {
  const value = record[key]
  if (typeof value !== 'string') throw invalid(`${path} must be a string`)
  return value
}

export function nonEmptyStringAt(record: Record<string, unknown>, key: string, path: string): string {
  const value = stringAt(record, key, path)
  if (!value) throw invalid(`${path} must not be empty`)
  return value
}

export function optionalStringAt(
  record: Record<string, unknown>,
  key: string,
  path: string,
): string | undefined {
  return record[key] === undefined ? undefined : stringAt(record, key, path)
}

export function booleanAt(record: Record<string, unknown>, key: string, path: string): boolean {
  const value = record[key]
  if (typeof value !== 'boolean') throw invalid(`${path} must be a boolean`)
  return value
}

export function optionalNumberAt(
  record: Record<string, unknown>,
  key: string,
  path: string,
): number | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalid(`${path} must be a finite number`)
  }
  return value
}

export function nonNegativeIntegerAt(record: Record<string, unknown>, key: string, path: string): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid(`${path} must be a non-negative integer`)
  }
  return value
}

export function uidValue(value: unknown, path: string): string {
  if (!isMemoExportUid(value)) throw invalid(`${path} must be a valid UID`)
  return value
}

export function uidAt(record: Record<string, unknown>, key: string, path: string): string {
  return uidValue(record[key], path)
}

export function entryPathAt(record: Record<string, unknown>, key: string, path: string): string {
  const value = stringAt(record, key, path)
  if (!isMemoExportEntryPath(value)) throw invalid(`${path} must be a safe archive entry path`)
  return value
}

export function timestampAt(record: Record<string, unknown>, key: string, path: string): number {
  const value = stringAt(record, key, path)
  if (!isMemoExportTimestamp(value)) throw invalid(`${path} must be an RFC 3339 UTC timestamp`)
  return Math.floor(Date.parse(value) / 1000)
}

export function isAbsoluteUri(value: string): boolean {
  try {
    return Boolean(new URL(value).protocol)
  } catch {
    return false
  }
}

export function recordPath(memo: ImportedMemo): string {
  return `memos/${memo.uid}.json`
}

export function unixSeconds(timestamp: string): number | null {
  const millis = Date.parse(timestamp)
  return Number.isNaN(millis) ? null : Math.floor(millis / 1000)
}

export function invalid(message: string): MemoImportError {
  return new MemoImportError(400, 'memo_import_invalid', message)
}

export function tooLarge(message: string): MemoImportError {
  return new MemoImportError(413, 'memo_import_too_large', message)
}

export function chunks<T>(values: readonly T[], size: number): T[][] {
  const output: T[][] = []
  for (let offset = 0; offset < values.length; offset += size) {
    output.push(values.slice(offset, offset + size))
  }
  return output
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

export function stagingKey(userId: string, sessionId: string): string {
  return `memo-import/${userId}/${sessionId}`
}

export function stagedPartKey(storageKey: string, offset: number): string {
  return `${storageKey}/${offset}`
}

export async function loadMemoRows(db: D1Database, ids: readonly string[]): Promise<Map<string, MemoRowInfo>> {
  const rows = new Map<string, MemoRowInfo>()
  const unique = [...new Set(ids.filter((id) => isValidId(id)))]
  for (const chunk of chunks(unique, LOOKUP_CHUNK)) {
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(', ')
    const { results } = await db
      .prepare(
        `SELECT id, user_id, parent_id, state, rev
           FROM memos_items
          WHERE id IN (${placeholders})`,
      )
      .bind(...chunk)
      .all<MemoRowInfo>()
    for (const row of results) rows.set(row.id, row)
  }
  return rows
}

export async function loadAttachmentRows(
  db: D1Database,
  ids: readonly string[],
): Promise<Map<string, AttachmentRowInfo>> {
  const rows = new Map<string, AttachmentRowInfo>()
  const unique = [...new Set(ids)]
  for (const chunk of chunks(unique, LOOKUP_CHUNK)) {
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(', ')
    const { results } = await db
      .prepare(
        `SELECT id, user_id, memo_id, filename, mime, size, storage, storage_key
           FROM memos_attachments
          WHERE id IN (${placeholders})`,
      )
      .bind(...chunk)
      .all<AttachmentRowInfo>()
    for (const row of results) rows.set(row.id, row)
  }
  return rows
}

export async function currentAttachmentIds(
  db: D1Database,
  userId: string,
  memoId: string,
): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT id FROM memos_attachments WHERE user_id = ?1 AND memo_id = ?2')
    .bind(userId, memoId)
    .all<{ id: string }>()
  return results.map((row) => row.id)
}
