/** Shared row lookups, path helpers and batched queries for cloud drive files. */
import { autoSuffixName } from '@shared/clouddrive/model'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { foldName, parseFolderMeta, type CloudDriveFileRow } from './lib'
export const MAX_DESCENDANTS = 5000

export function parentPathOfEntry(path: string): string {
  const index = path.lastIndexOf('/')
  return index <= 0 ? '/' : path.slice(0, index)
}

export const LIST_TOTAL_CAP = 10_000

export const CHUNK = 90

export function requireNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw ApiError.badRequest('The cursor is invalid')
  return value
}

/**
 * The hiding rules each of these folders carries in its own `metadata` JSON. The metadata table keeps
 * the rules a mount-path view sets, the folder row keeps the ones the inspector sets, and a caller
 * that shows a list has to honour both — otherwise the same rule hides a file in one view and not
 * another.
 */
export async function folderHiddenPatterns(
  db: D1Database,
  userId: string,
  mountId: string,
  paths: readonly string[],
): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>()
  const unique = [...new Set(paths)]
  for (let offset = 0; offset < unique.length; offset += CHUNK) {
    const chunk = unique.slice(offset, offset + CHUNK)
    const placeholders = chunk.map(() => '?').join(', ')
    const { results } = await db.prepare(
      `SELECT path, metadata FROM CloudDrive_files
        WHERE user_id = ? AND mount_id = ? AND kind = 'folder' AND path IN (${placeholders})`,
    ).bind(userId, mountId, ...chunk).all<{ path: string; metadata: string }>()
    for (const row of results ?? []) {
      const patterns = parseFolderMeta(row.metadata).hiddenPatterns
      if (patterns.length > 0) found.set(row.path, patterns)
    }
  }
  return found
}

export async function liveSibling(
  db: D1Database,
  userId: string,
  mountId: string,
  parentId: string,
  nameFolded: string,
  excludeId?: string,
): Promise<CloudDriveFileRow | null> {
  const exclude = excludeId ? ' AND id <> ?' : ''
  const params: unknown[] = [userId, mountId, parentId, nameFolded]
  if (excludeId) params.push(excludeId)
  return await db.prepare(
    `SELECT * FROM CloudDrive_files
      WHERE user_id = ? AND mount_id = ? AND parent_id = ? AND name_folded = ?
        AND deleted_at IS NULL${exclude}
      LIMIT 1`,
  ).bind(...params).first<CloudDriveFileRow>()
}

/** `name`, then `name (1)`, … and a random tail after a hundred attempts. */
export async function availableName(
  db: D1Database,
  userId: string,
  mountId: string,
  parentId: string,
  name: string,
  excludeId?: string,
): Promise<string> {
  for (let attempt = 0; attempt <= 100; attempt++) {
    const candidate = attempt === 0 ? name : autoSuffixName(name, attempt)
    if (!await liveSibling(db, userId, mountId, parentId, foldName(candidate), excludeId)) return candidate
  }
  const dot = name.lastIndexOf('.')
  const base = dot <= 0 ? name : name.slice(0, dot)
  const extension = dot <= 0 ? '' : name.slice(dot)
  return `${base} (${newId().slice(-4)})${extension}`
}

export async function liveAtPath(
  db: D1Database,
  userId: string,
  mountId: string,
  path: string,
  excludeId?: string,
): Promise<CloudDriveFileRow | null> {
  const exclude = excludeId ? ' AND id <> ?' : ''
  const params: unknown[] = [userId, mountId, path]
  if (excludeId) params.push(excludeId)
  return await db.prepare(
    `SELECT * FROM CloudDrive_files
      WHERE user_id = ? AND mount_id = ? AND path = ? AND deleted_at IS NULL${exclude}
      LIMIT 1`,
  ).bind(...params).first<CloudDriveFileRow>()
}

/** Look a row up by id alone; the route then resolves its mount for the entry view. */
export async function getFileById(
  db: D1Database,
  userId: string,
  id: string,
  options: { includeTrash?: boolean } = {},
): Promise<CloudDriveFileRow | null> {
  const sql = options.includeTrash
    ? `SELECT * FROM CloudDrive_files WHERE user_id = ? AND id = ?`
    : `SELECT * FROM CloudDrive_files WHERE user_id = ? AND id = ? AND deleted_at IS NULL`
  return await db.prepare(sql).bind(userId, id).first<CloudDriveFileRow>()
}

export async function getRowById(
  db: D1Database,
  userId: string,
  mountId: string,
  id: string,
): Promise<CloudDriveFileRow | null> {
  return await db.prepare(
    `SELECT * FROM CloudDrive_files WHERE user_id = ? AND mount_id = ? AND id = ?`,
  ).bind(userId, mountId, id).first<CloudDriveFileRow>()
}

export async function descendantCount(
  db: D1Database,
  userId: string,
  mountId: string,
  path: string,
): Promise<number> {
  const row = await db.prepare(
    `SELECT COUNT(*) AS count FROM CloudDrive_files
      WHERE user_id = ? AND mount_id = ? AND deleted_at IS NULL
        AND substr(path, 1, length(?) + 1) = ? || '/'`,
  ).bind(userId, mountId, path, path).first<{ count: number }>()
  return row?.count ?? 0
}

export function descendantPathUpdate(
  db: D1Database,
  userId: string,
  mountId: string,
  oldPath: string,
  newPath: string,
  now: number,
): D1PreparedStatement {
  // `substr` rather than `LIKE`: a folder named `100%` must not match `100x`.
  return db.prepare(
    `UPDATE CloudDrive_files
        SET path = ? || substr(path, length(?) + 1), updated_at = ?
      WHERE user_id = ? AND mount_id = ?
        AND substr(path, 1, length(?) + 1) = ? || '/'`,
  ).bind(newPath, oldPath, now, userId, mountId, oldPath, oldPath)
}

/**
 * Move every path-scoped policy row with the entry that owns the path. These updates must travel in
 * the same D1 batch as `CloudDrive_files`: a committed file move with stale locks, request targets or
 * sync roots would silently change what those controls mean.
 * API key prefixes are global across mounts, so they are intentionally not migrated here.
 */
export function dependentPathUpdates(
  db: D1Database,
  userId: string,
  mountId: string,
  oldPath: string,
  newPath: string,
  now: number,
  descendants: boolean,
): D1PreparedStatement[] {
  const next = (column: string) => `${column} = ?1 || substr(${column}, length(?2) + 1)`
  const scope = (column: string) => descendants
    ? `(${column} = ?3 OR substr(${column}, 1, length(?3) + 1) = ?3 || '/')`
    : `${column} = ?3`
  const common = [newPath, oldPath, oldPath, userId] as const
  return [
    db.prepare(
      `UPDATE CloudDrive_meta SET ${next('path')}, updated_at = ?6
        WHERE user_id = ?4 AND mount_id = ?5 AND ${scope('path')}`,
    ).bind(...common, mountId, now),
    db.prepare(
      `UPDATE CloudDrive_meta_unlocks SET ${next('path')}
        WHERE user_id = ?4 AND mount_id = ?5 AND ${scope('path')}`,
    ).bind(...common, mountId),
    db.prepare(
      `UPDATE CloudDrive_vault_unlocks SET ${next('path')}
        WHERE user_id = ?4 AND mount_id = ?5 AND ${scope('path')}`,
    ).bind(...common, mountId),
    db.prepare(
      `UPDATE CloudDrive_file_requests SET ${next('target_path')}
        WHERE user_id = ?4 AND target_mount = ?5 AND ${scope('target_path')}`,
    ).bind(...common, mountId),
    db.prepare(
      `UPDATE CloudDrive_shares SET ${next('path')}
        WHERE user_id = ?4 AND mount_id = ?5 AND ${scope('path')}`,
    ).bind(...common, mountId),
    db.prepare(
      `UPDATE CloudDrive_sync_targets SET ${next('remote_path')}, updated_at = ?6
        WHERE user_id = ?4 AND mount_id = ?5 AND ${scope('remote_path')}`,
    ).bind(...common, mountId, now),
  ]
}

export async function liveIdsByPrefix(
  db: D1Database,
  userId: string,
  mountId: string,
  root: CloudDriveFileRow,
): Promise<string[]> {
  if (root.kind === 'file') return [root.id]
  const { results } = await db.prepare(
    `SELECT id FROM CloudDrive_files
      WHERE user_id = ? AND mount_id = ? AND deleted_at IS NULL
        AND (id = ? OR substr(path, 1, length(?) + 1) = ? || '/')`,
  ).bind(userId, mountId, root.id, root.path, root.path).all<{ id: string }>()
  return (results ?? []).map((row) => row.id)
}

export async function rowsByIds(
  db: D1Database,
  userId: string,
  mountId: string,
  ids: readonly string[],
): Promise<CloudDriveFileRow[]> {
  return await rowsByColumn(db, userId, mountId, ids, 'id')
}

/** The same lookup by virtual path, so a batch call hands over one query per chunk. */
export async function rowsByPaths(
  db: D1Database,
  userId: string,
  mountId: string,
  paths: readonly string[],
): Promise<CloudDriveFileRow[]> {
  return await rowsByColumn(db, userId, mountId, paths, 'path')
}

export async function rowsByColumn(
  db: D1Database,
  userId: string,
  mountId: string,
  values: readonly string[],
  column: 'id' | 'path',
): Promise<CloudDriveFileRow[]> {
  const rows: CloudDriveFileRow[] = []
  for (let offset = 0; offset < values.length; offset += CHUNK) {
    const chunk = values.slice(offset, offset + CHUNK)
    if (chunk.length === 0) continue
    const placeholders = chunk.map(() => '?').join(', ')
    const { results } = await db.prepare(
      `SELECT * FROM CloudDrive_files
        WHERE user_id = ? AND mount_id = ? AND ${column} IN (${placeholders})`,
    ).bind(userId, mountId, ...chunk).all<CloudDriveFileRow>()
    rows.push(...(results ?? []))
  }
  return rows
}

export function chunkStatements(
  ids: readonly string[],
  build: (placeholders: string, chunk: string[]) => D1PreparedStatement,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = []
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const chunk = ids.slice(offset, offset + CHUNK)
    if (chunk.length === 0) continue
    statements.push(build(chunk.map(() => '?').join(', '), chunk))
  }
  return statements
}

export function parentPathOfEntry(path: string): string {
  const index = path.lastIndexOf('/')
  return index <= 0 ? '/' : path.slice(0, index)
}
