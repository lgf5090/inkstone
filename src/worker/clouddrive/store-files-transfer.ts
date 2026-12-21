/** Move and copy operations with conflict resolution. */
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { chunkedBatch, foldName, initialsOf, type CloudDriveFileRow } from './lib'
import { MAX_DESCENDANTS, availableName, dependentPathUpdates, descendantCount, descendantPathUpdate, getRowById, liveSibling, rowsByIds } from './store-files-support'
import { trashEntries } from './store-files-trash'
export interface TransferConflict {
  mode: 'rename' | 'overwrite' | 'skip'
}

export interface TransferResult {
  id: string
  ok: boolean
  error?: string
  toPath?: string
  /** A cross-mount move copied the row but could not trash the source; the caller can retry safely. */
  sourceRetained?: boolean
}

export function parentPathOfEntry(path: string): string {
  const index = path.lastIndexOf('/')
  return index <= 0 ? '/' : path.slice(0, index)
}

export async function resolveConflict(
  db: D1Database,
  userId: string,
  mountId: string,
  targetParent: CloudDriveFileRow,
  row: CloudDriveFileRow,
  existing: CloudDriveFileRow,
  conflict: TransferConflict,
  now: number,
): Promise<{ name: string } | { skipped: true }> {
  if (conflict.mode === 'skip') return { skipped: true }
  if (conflict.mode === 'overwrite') {
    await trashEntries(db, userId, mountId, [existing.id], now)
    return { name: row.name }
  }
  // The conflicting row is live, so the first `name (1)` candidate is the first free one.
  return { name: await availableName(db, userId, mountId, targetParent.id, row.name) }
}

/** Keep only selected roots so a folder and one of its descendants are not transferred twice. */
export async function selectedRootIds(
  db: D1Database,
  userId: string,
  mountId: string,
  ids: readonly string[],
): Promise<string[]> {
  const selected = await rowsByIds(db, userId, mountId, ids)
  const liveById = new Map(selected.filter((row) => row.deleted_at === null).map((row) => [row.id, row]))
  return ids.filter((id) => {
    if (!liveById.has(id)) return true
    let current = liveById.get(id)
    while (current?.parent_id) {
      if (liveById.has(current.parent_id)) return false
      current = liveById.get(current.parent_id)
    }
    return true
  })
}

export async function moveEntries(
  db: D1Database,
  userId: string,
  mountId: string,
  ids: readonly string[],
  targetParent: CloudDriveFileRow,
  conflict: TransferConflict,
  now: number,
): Promise<TransferResult[]> {
  // A selection can contain a folder and one of its descendants. Moving both would tear the child
  // out of the folder after the folder's subtree had already moved; keep only the selected roots.
  const roots = await selectedRootIds(db, userId, mountId, ids)
  const results: TransferResult[] = []
  for (const id of roots) {
    const row = await getRowById(db, userId, mountId, id)
    if (!row || row.deleted_at !== null) {
      results.push({ id, ok: false, error: 'not_found' })
      continue
    }
    if (row.id === targetParent.id
      || (row.kind === 'folder' && (targetParent.path === row.path || targetParent.path.startsWith(`${row.path}/`)))) {
      throw ApiError.badRequest('A folder cannot be moved into itself')
    }
    if (row.parent_id === targetParent.id) {
      results.push({ id, ok: true, toPath: row.path })
      continue
    }

    let name = row.name
    const existing = await liveSibling(db, userId, mountId, targetParent.id, row.name_folded, row.id)
    if (existing) {
      const resolved = await resolveConflict(db, userId, mountId, targetParent, row, existing, conflict, now)
      if ('skipped' in resolved) {
        results.push({ id, ok: false, error: 'conflict' })
        continue
      }
      name = resolved.name
    }

    const nextPath = targetParent.path === '/' ? `/${name}` : `${targetParent.path}/${name}`
    const statements: D1PreparedStatement[] = []
    if (row.kind === 'folder') {
      const descendants = await descendantCount(db, userId, mountId, row.path)
      if (descendants > MAX_DESCENDANTS) throw ApiError.tooLarge('The folder is too large to move synchronously')
      statements.push(descendantPathUpdate(db, userId, mountId, row.path, nextPath, now))
    }
    statements.push(db.prepare(
      `UPDATE CloudDrive_files
          SET parent_id = ?, name = ?, name_folded = ?, name_initials = ?, path = ?, updated_at = ?
        WHERE user_id = ? AND mount_id = ? AND id = ?`,
    ).bind(targetParent.id, name, foldName(name), initialsOf(name), nextPath, now, userId, mountId, row.id))
    statements.push(...dependentPathUpdates(db, userId, mountId, row.path, nextPath, now, row.kind === 'folder'))
    await db.batch(statements)
    results.push({ id, ok: true, toPath: nextPath })
  }
  return results
}

export interface CopyRow {
  source: CloudDriveFileRow
  id: string
  parentId: string
  name: string
  path: string
}

export async function copyEntries(
  db: D1Database,
  userId: string,
  mountId: string,
  ids: readonly string[],
  targetParent: CloudDriveFileRow,
  conflict: TransferConflict,
  now: number,
  targetMountId: string = mountId,
): Promise<TransferResult[]> {
  const results: TransferResult[] = []
  const roots = await selectedRootIds(db, userId, mountId, ids)
  for (const id of roots) {
    const source = await getRowById(db, userId, mountId, id)
    if (!source || source.deleted_at !== null) {
      results.push({ id, ok: false, error: 'not_found' })
      continue
    }
    if (targetMountId === mountId && (source.id === targetParent.id
      || (source.kind === 'folder' && (targetParent.path === source.path || targetParent.path.startsWith(`${source.path}/`))))) {
      throw ApiError.badRequest('A folder cannot be copied into itself')
    }

    let name = source.name
    const existing = await liveSibling(db, userId, targetMountId, targetParent.id, source.name_folded)
    if (existing) {
      const resolved = await resolveConflict(db, userId, targetMountId, targetParent, source, existing, conflict, now)
      if ('skipped' in resolved) {
        results.push({ id, ok: false, error: 'conflict' })
        continue
      }
      name = resolved.name
    }
    const rootPath = targetParent.path === '/' ? `/${name}` : `${targetParent.path}/${name}`

    const sources: CloudDriveFileRow[] = [source]
    if (source.kind === 'folder') {
      const { results: descendants } = await db.prepare(
        `SELECT * FROM CloudDrive_files
          WHERE user_id = ? AND mount_id = ? AND deleted_at IS NULL
            AND substr(path, 1, length(?) + 1) = ? || '/'
          ORDER BY length(path), path`,
      ).bind(userId, mountId, source.path, source.path).all<CloudDriveFileRow>()
      sources.push(...(descendants ?? []))
    }
    if (sources.length > MAX_DESCENDANTS + 1) {
      throw ApiError.tooLarge('The folder is too large to copy synchronously')
    }
    if (sources.some((row) => row.storage_kind !== 'r2')) {
      results.push({ id, ok: false, error: 'not_supported' })
      continue
    }

    const idMap = new Map<string, string>([[source.id, newId()]])
    const copies: CopyRow[] = [{
      source,
      id: idMap.get(source.id)!,
      parentId: targetParent.id,
      name,
      path: rootPath,
    }]
    for (const child of sources.slice(1)) {
      const newIdForChild = newId()
      idMap.set(child.id, newIdForChild)
      copies.push({
        source: child,
        id: newIdForChild,
        parentId: idMap.get(child.parent_id) ?? targetParent.id,
        name: child.name,
        path: `${rootPath}${child.path.slice(source.path.length)}`,
      })
    }

    const fileStatements = copies.map((copy) => db.prepare(
      `INSERT INTO CloudDrive_files
         (id, user_id, mount_id, parent_id, kind, name, name_folded, name_initials, path,
          category, mime, size, etag, checksum, storage_kind, storage_key, metadata, color,
          starred_at, last_viewed_at, deleted_at, trash_batch, created_at, updated_at, uploaded_at, modified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
    ).bind(
      copy.id, userId, targetMountId, copy.parentId, copy.source.kind, copy.name,
      foldName(copy.name), initialsOf(copy.name), copy.path,
      copy.source.category, copy.source.mime, copy.source.size, copy.source.etag,
      copy.source.checksum, copy.source.storage_kind,
      // A copy shares the object with its source; only the last row reference may delete it.
      copy.source.storage_key, copy.source.metadata, copy.source.color,
      now, now, now, copy.source.modified_at,
    ))
    const policyStatements: D1PreparedStatement[] = []
    if (source.kind === 'folder') {
      // Folder policy is path-scoped rather than stored on the file row. Copy it with the tree so a
      // cross-mount copy cannot turn hidden or password-protected content into an open directory.
      const { results: metas } = await db.prepare(
        `SELECT * FROM CloudDrive_meta
          WHERE user_id = ? AND mount_id = ?
            AND (path = ? OR substr(path, 1, length(?) + 1) = ? || '/')`,
      ).bind(userId, mountId, source.path, source.path, source.path).all<{
        path: string; header_md: string; footer_md: string; hide_patterns: string; password_hash: string
        inherit_header: number; inherit_footer: number; inherit_hide: number; inherit_password: number
        vault: number; created_at: number
      }>()
      // A renamed or overwritten destination may carry policy left by an older folder at the same
      // path. Remove that subtree's policy and unlocks before installing the source's current rules.
      const targetScope = `(path = ? OR substr(path, 1, length(?) + 1) = ? || '/')`
      policyStatements.push(
        db.prepare(`DELETE FROM CloudDrive_meta WHERE user_id = ? AND mount_id = ? AND ${targetScope}`)
          .bind(userId, targetMountId, rootPath, rootPath, rootPath),
        db.prepare(`DELETE FROM CloudDrive_meta_unlocks WHERE user_id = ? AND mount_id = ? AND ${targetScope}`)
          .bind(userId, targetMountId, rootPath, rootPath, rootPath),
        db.prepare(`DELETE FROM CloudDrive_vault_unlocks WHERE user_id = ? AND mount_id = ? AND ${targetScope}`)
          .bind(userId, targetMountId, rootPath, rootPath, rootPath),
      )
      for (const meta of metas ?? []) {
        policyStatements.push(db.prepare(
          `INSERT INTO CloudDrive_meta
             (user_id,mount_id,path,header_md,footer_md,hide_patterns,password_hash,
              inherit_header,inherit_footer,inherit_hide,inherit_password,vault,created_at,updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id,mount_id,path) DO UPDATE SET
             header_md = excluded.header_md, footer_md = excluded.footer_md,
             hide_patterns = excluded.hide_patterns, password_hash = excluded.password_hash,
             inherit_header = excluded.inherit_header, inherit_footer = excluded.inherit_footer,
             inherit_hide = excluded.inherit_hide, inherit_password = excluded.inherit_password,
             vault = excluded.vault, created_at = excluded.created_at, updated_at = excluded.updated_at`,
        ).bind(
          userId, targetMountId, `${rootPath}${meta.path.slice(source.path.length)}`,
          meta.header_md, meta.footer_md, meta.hide_patterns, meta.password_hash,
          meta.inherit_header, meta.inherit_footer, meta.inherit_hide, meta.inherit_password,
          meta.vault, meta.created_at, now,
        ))
      }
    }
    // Policies are written first: if a later file chunk fails, any partial copy is still hidden or
    // locked rather than briefly exposed without the source folder's access rules.
    const statements = [...policyStatements, ...fileStatements]
    try {
      await chunkedBatch(db, statements)
    } catch (error) {
      // A chunk that failed leaves the earlier chunks applied, so report it against this root instead
      // of failing the request and hiding which copy is half-done.
      console.warn('[clouddrive] copying an entry failed:', id, error)
      results.push({ id, ok: false, error: 'copy_failed' })
      continue
    }
    results.push({ id, ok: true, toPath: rootPath })
  }
  return results
}
