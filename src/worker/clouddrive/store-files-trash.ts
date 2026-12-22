/** Trash listing, restore, purge targets and storage cleanup. */
import { CLOUDDRIVE_LIMITS, autoSuffixName, restoredName } from '@shared/clouddrive/model'
import type { Env } from '../env'
import { deleteFileParts } from './distributed'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { decodeCursor, encodeCursor, foldName, initialsOf, type CloudDriveFileRow } from './lib'
import { LIST_TOTAL_CAP, chunkStatements, descendantPathUpdate, getRowById, liveAtPath, liveIdsByPrefix, requireNumber, rowsByIds } from './store-files-support'
import { parentPathOfEntry } from './store-files-transfer'
/**
 * Trash is one page of *deleted roots*: a folder that went to the trash with its contents is listed
 * once, with `descendant_trashed` saying there is more under it, because restoring the folder restores
 * them too. A child whose own parent is still live — the reader deleted one file out of a live folder —
 * is its own root and stays visible.
 */
export interface CloudDriveTrashRow extends CloudDriveFileRow {
  /** True when the folder holds more trashed items than the row itself; restoring it restores them. */
  descendantsTrashed: boolean
}

export async function listTrash(
  db: D1Database,
  userId: string,
  mountId: string,
  options: { cursor?: string; limit: number },
): Promise<{ folders: CloudDriveTrashRow[]; files: CloudDriveTrashRow[]; cursor: string | null; total: number | null }> {
  const clauses = [
    'f.user_id = ?',
    'f.mount_id = ?',
    'f.deleted_at IS NOT NULL',
    "f.name_folded <> '.keep'",
    `NOT EXISTS (
       SELECT 1 FROM CloudDrive_files p
        WHERE p.user_id = f.user_id AND p.id = f.parent_id AND p.deleted_at IS NOT NULL
     )`,
  ]
  const params: unknown[] = [userId, mountId]
  if (options.cursor) {
    const decoded = decodeCursor(options.cursor, 'uploaded')
    const deletedAt = requireNumber(decoded.v)
    clauses.push('(f.deleted_at < ? OR (f.deleted_at = ? AND f.id < ?))')
    params.push(deletedAt, deletedAt, decoded.id)
  }
  const where = clauses.join(' AND ')
  const [pageQuery, countQuery] = await Promise.all([
    db.prepare(
      `SELECT f.*, EXISTS (
          SELECT 1 FROM CloudDrive_files d
           WHERE d.user_id = f.user_id AND d.mount_id = f.mount_id AND d.deleted_at IS NOT NULL
             AND f.kind = 'folder'
             AND substr(d.path, 1, length(f.path) + 1) = f.path || '/'
         ) AS descendant_trashed
          FROM CloudDrive_files f
         WHERE ${where}
         ORDER BY f.deleted_at DESC, f.id DESC
         LIMIT ?`,
    ).bind(...params, options.limit).all<CloudDriveFileRow & { descendant_trashed: number | bigint }>(),
    db.prepare(
      `SELECT COUNT(*) AS count FROM CloudDrive_files f
        WHERE f.user_id = ? AND f.mount_id = ? AND f.deleted_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM CloudDrive_files p
             WHERE p.user_id = f.user_id AND p.id = f.parent_id AND p.deleted_at IS NOT NULL
          )`,
    ).bind(userId, mountId).first<{ count: number }>(),
  ])
  const rows: CloudDriveTrashRow[] = (pageQuery.results ?? []).map((row) => ({
    ...row,
    descendantsTrashed: Number(row.descendant_trashed) === 1,
  }))
  const last = rows[rows.length - 1]
  const cursor = last && rows.length === options.limit
    ? encodeCursor('uploaded', last.deleted_at ?? 0, last.id)
    : null
  const total = (countQuery?.count ?? 0) > LIST_TOTAL_CAP ? null : countQuery?.count ?? 0
  return {
    folders: rows.filter((row) => row.kind === 'folder'),
    files: rows.filter((row) => row.kind === 'file'),
    cursor,
    total,
  }
}

/** Move the requested roots and their subtrees to the trash under one batch id. */
export async function trashEntries(
  db: D1Database,
  userId: string,
  mountId: string,
  ids: readonly string[],
  now: number,
): Promise<number> {
  const roots = (await rowsByIds(db, userId, mountId, ids)).filter((row) => row.deleted_at === null)
  if (roots.length === 0) return 0
  const batch = newId()
  const trashIds = new Set<string>()
  for (const root of roots) {
    for (const id of await liveIdsByPrefix(db, userId, mountId, root)) trashIds.add(id)
  }
  const all = [...trashIds]

  const fileStatements = chunkStatements(all, (placeholders, chunk) => db.prepare(
    `UPDATE CloudDrive_files
        SET deleted_at = ?, trash_batch = ?, updated_at = ?
      WHERE user_id = ? AND id IN (${placeholders}) AND deleted_at IS NULL`,
  ).bind(now, batch, now, userId, ...chunk))
  // A share points at a live target; once that target is in the trash the public face must not
  // resolve it, so every affected id (including descendants) revokes its shares in the same batch.
  const shareStatements = chunkStatements(all, (placeholders, chunk) => db.prepare(
    `UPDATE CloudDrive_shares SET revoked_at = ?
      WHERE user_id = ? AND revoked_at IS NULL AND file_id IN (${placeholders})`,
  ).bind(now, userId, ...chunk))
  if (fileStatements.length === 0) return 0
  const results = await db.batch([...fileStatements, ...shareStatements])
  let changed = 0
  for (let index = 0; index < fileStatements.length; index++) {
    changed += Number((results[index]?.meta as { changes?: number } | undefined)?.changes ?? 0)
  }
  return changed
}

export async function chooseRestorePath(
  db: D1Database,
  userId: string,
  mountId: string,
  row: CloudDriveFileRow,
): Promise<{ name: string; path: string } | null> {
  const parentPath = parentPathOfEntry(row.path)
  if (!await liveAtPath(db, userId, mountId, row.path, row.id)) {
    return { name: row.name, path: row.path }
  }
  const first = restoredName(row.name)
  const firstPath = parentPath === '/' ? `/${first}` : `${parentPath}/${first}`
  if (!await liveAtPath(db, userId, mountId, firstPath, row.id)) {
    return { name: first, path: firstPath }
  }
  for (let attempt = 1; attempt <= 100; attempt++) {
    const candidate = autoSuffixName(first, attempt)
    const candidatePath = parentPath === '/' ? `/${candidate}` : `${parentPath}/${candidate}`
    if (!await liveAtPath(db, userId, mountId, candidatePath, row.id)) {
      return { name: candidate, path: candidatePath }
    }
  }
  return null
}

export async function restoreRow(
  db: D1Database,
  userId: string,
  mountId: string,
  row: CloudDriveFileRow,
  now: number,
): Promise<CloudDriveFileRow> {
  const chosen = await chooseRestorePath(db, userId, mountId, row)
  if (!chosen) throw ApiError.conflict('A name could not be found for the restored entry')
  const statements: D1PreparedStatement[] = []
  if (row.kind === 'folder' && chosen.path !== row.path) {
    statements.push(descendantPathUpdate(db, userId, mountId, row.path, chosen.path, now))
  }
  statements.push(db.prepare(
    `UPDATE CloudDrive_files
        SET name = ?, name_folded = ?, name_initials = ?, path = ?,
            deleted_at = NULL, trash_batch = NULL, updated_at = ?
      WHERE user_id = ? AND mount_id = ? AND id = ?`,
  ).bind(
    chosen.name, foldName(chosen.name), initialsOf(chosen.name), chosen.path, now,
    userId, mountId, row.id,
  ))
  if (row.kind === 'folder') {
    // The trash lists one root for a whole subtree, so restoring that root brings its contents back
    // with it. Paths have already been rewritten above, so the prefix is the restored one.
    statements.push(db.prepare(
      `UPDATE CloudDrive_files
          SET deleted_at = NULL, trash_batch = NULL, updated_at = ?
        WHERE user_id = ? AND mount_id = ? AND deleted_at IS NOT NULL AND id <> ?
          AND substr(path, 1, length(?) + 1) = ? || '/'`,
    ).bind(now, userId, mountId, row.id, chosen.path, chosen.path))
  }
  await db.batch(statements)
  return await getRowById(db, userId, mountId, row.id) ?? row
}

export interface RestoreResult {
  id: string
  ok: boolean
  entry?: CloudDriveFileRow
  error?: string
}

async function hasMissingAncestor(
  db: D1Database,
  userId: string,
  mountId: string,
  row: CloudDriveFileRow,
): Promise<boolean> {
  let parentId = row.parent_id
  for (let depth = 0; parentId; depth++) {
    if (depth > CLOUDDRIVE_LIMITS.depthMax) return true
    const parent = await getRowById(db, userId, mountId, parentId)
    if (!parent) return true
    parentId = parent.parent_id
  }
  return false
}

/** Restore each row after its trashed ancestors, renaming on a path conflict. */
export async function restoreEntries(
  db: D1Database,
  userId: string,
  mountId: string,
  ids: readonly string[],
  now: number,
): Promise<RestoreResult[]> {
  const results: RestoreResult[] = []
  for (const id of ids) {
    const row = await getRowById(db, userId, mountId, id)
    if (!row || row.deleted_at === null) {
      results.push({ id, ok: false, error: 'not_found' })
      continue
    }
    if (await hasMissingAncestor(db, userId, mountId, row)) {
      results.push({ id, ok: false, error: 'parent_missing' })
      continue
    }
    const chain: string[] = []
    let cursor: CloudDriveFileRow | null = row
    for (let depth = 0; cursor && depth <= CLOUDDRIVE_LIMITS.depthMax; depth++) {
      if (cursor.deleted_at !== null) chain.push(cursor.id)
      if (!cursor.parent_id) break
      const parent: CloudDriveFileRow | null = await getRowById(db, userId, mountId, cursor.parent_id)
      if (!parent || parent.deleted_at === null) break
      cursor = parent
    }
    try {
      for (const ancestorId of chain.reverse()) {
        const ancestor = await getRowById(db, userId, mountId, ancestorId)
        if (ancestor && ancestor.deleted_at !== null) await restoreRow(db, userId, mountId, ancestor, now)
      }
      const restored = await getRowById(db, userId, mountId, id)
      results.push(restored
        ? { id, ok: true, entry: restored }
        : { id, ok: false, error: 'not_found' })
    } catch (error) {
      if (error instanceof ApiError) {
        results.push({ id, ok: false, error: error.code })
      } else {
        throw error
      }
    }
  }
  return results
}

export interface PurgeTarget {
  id: string
  storage_key: string | null
}

export async function purgeTargets(
  db: D1Database,
  userId: string,
  mountId: string | null,
  roots: readonly CloudDriveFileRow[],
): Promise<PurgeTarget[]> {
  const targets = new Map<string, PurgeTarget>()
  for (const root of roots) {
    const params: unknown[] = [userId]
    let sql = `SELECT id, storage_key FROM CloudDrive_files
                WHERE user_id = ? AND deleted_at IS NOT NULL`
    if (mountId) {
      sql += ' AND mount_id = ?'
      params.push(mountId)
    }
    if (root.kind === 'folder') {
      sql += " AND (id = ? OR substr(path, 1, length(?) + 1) = ? || '/')"
      params.push(root.id, root.path, root.path)
    } else {
      sql += ' AND id = ?'
      params.push(root.id)
    }
    const { results } = await db.prepare(sql).bind(...params).all<PurgeTarget>()
    for (const target of results ?? []) targets.set(target.id, target)
  }
  return [...targets.values()]
}

/**
 * Whether any live row or stored version still points at an object.
 *
 * Deliberately not scoped to one account: a saved shared item is another user's row over the same
 * bytes, so a per-user check would let the owner's purge delete data the reader can still open.
 */
export async function storageKeyReferenced(db: D1Database, key: string): Promise<boolean> {
  const row = await db.prepare(
    `SELECT (SELECT COUNT(*) FROM CloudDrive_files WHERE storage_key = ?1)
          + (SELECT COUNT(*) FROM CloudDrive_file_versions WHERE storage_key = ?1)
          + (SELECT COUNT(*) FROM CloudDrive_snapshot_items
              WHERE json_extract(payload, '$.file.storage_key') = ?1) AS count`,
  ).bind(key).first<{ count: number }>()
  return (row?.count ?? 0) > 0
}

export async function purgeRows(
  db: D1Database,
  userId: string,
  targets: readonly PurgeTarget[],
  env: Env,
): Promise<{ deleted: number; failed: number }> {
  if (targets.length === 0) return { deleted: 0, failed: 0 }
  const ids = targets.map((target) => target.id)
  let failed = await deleteFileParts(db, env, userId, ids)

  const versionKeys: string[] = []
  for (let offset = 0; offset < ids.length; offset += 90) {
    const chunk = ids.slice(offset, offset + 90)
    const placeholders = chunk.map(() => '?').join(', ')
    const versions = await db.prepare(
      `SELECT storage_key FROM CloudDrive_file_versions WHERE user_id = ? AND file_id IN (${placeholders})`,
    ).bind(userId, ...chunk).all<{ storage_key: string }>()
    for (const version of versions.results ?? []) versionKeys.push(version.storage_key)
  }
  const tagStatements = chunkStatements(ids, (placeholders, chunk) => db.prepare(
    `DELETE FROM CloudDrive_file_tags WHERE user_id = ? AND file_id IN (${placeholders})`,
  ).bind(userId, ...chunk))
  const versionStatements = chunkStatements(ids, (placeholders, chunk) => db.prepare(
    `DELETE FROM CloudDrive_file_versions WHERE user_id = ? AND file_id IN (${placeholders})`,
  ).bind(userId, ...chunk))
  const rowStatements = chunkStatements(ids, (placeholders, chunk) => db.prepare(
    `DELETE FROM CloudDrive_files WHERE user_id = ? AND id IN (${placeholders})`,
  ).bind(userId, ...chunk))
  // A purged file must stop authorising: an ACL grant or a share link that outlives its row is a ghost
  // that reads as a live permission to anything that joins on the id alone.
  const now = Date.now()
  const aclStatements = chunkStatements(ids, (placeholders, chunk) => db.prepare(
    `UPDATE CloudDrive_acl SET revoked_at = ?
      WHERE owner_id = ? AND revoked_at IS NULL AND file_id IN (${placeholders})`,
  ).bind(now, userId, ...chunk))
  const shareStatements = chunkStatements(ids, (placeholders, chunk) => db.prepare(
    `UPDATE CloudDrive_shares SET revoked_at = ?
      WHERE user_id = ? AND revoked_at IS NULL AND file_id IN (${placeholders})`,
  ).bind(now, userId, ...chunk))
  await db.batch([...tagStatements, ...versionStatements, ...aclStatements, ...shareStatements, ...rowStatements])

  const keys = [...new Set([
    ...targets.map((target) => target.storage_key),
    ...versionKeys,
  ].filter((key): key is string => !!key))]
  for (const key of keys) {
    if (await storageKeyReferenced(db, key)) continue
    if (!env.FILES) continue
    try {
      await env.FILES.delete(key)
    } catch (error) {
      // The row is already gone, so the object is now an orphan rather than a failed delete of a
      // referenced object. Report it in `failed` instead of pretending the purge completed.
      console.warn('[clouddrive] purging an R2 object failed:', key, error)
      failed++
    }
  }
  return { deleted: ids.length, failed }
}

export async function purgeTrashEntries(
  db: D1Database,
  userId: string,
  mountId: string,
  ids: readonly string[],
  env: Env,
): Promise<{ deleted: number; failed: number }> {
  const rows = await rowsByIds(db, userId, mountId, ids)
  const trashed = rows.filter((row) => row.deleted_at !== null)
  const targets = await purgeTargets(db, userId, mountId, trashed)
  const result = await purgeRows(db, userId, targets, env)
  return { deleted: result.deleted, failed: result.failed + (ids.length - trashed.length) }
}

export async function purgeAllTrash(
  db: D1Database,
  userId: string,
  env: Env,
): Promise<{ deleted: number; failed: number }> {
  // Every trashed row is already a target, so one read of them beats expanding each root's subtree
  // and de-duplicating the same folders back out again.
  const { results } = await db.prepare(
    `SELECT id, storage_key FROM CloudDrive_files WHERE user_id = ? AND deleted_at IS NOT NULL`,
  ).bind(userId).all<PurgeTarget>()
  return await purgeRows(db, userId, results ?? [], env)
}
