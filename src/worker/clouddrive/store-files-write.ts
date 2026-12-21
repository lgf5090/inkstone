/** File and folder creation, rename, view marking and flags. */
import { type CloudDriveCategory } from '@shared/clouddrive/model'
import { organizerColorOrNull } from '@shared/organizer-colors'
import { newId } from '../lib/id'
import { foldName, initialsOf, type CloudDriveFileRow } from './lib'
import { MAX_DESCENDANTS, availableName, dependentPathUpdates, descendantCount, descendantPathUpdate, getRowById, liveSibling } from './store-files-support'
import { parentPathOfEntry } from './store-files-transfer'
export interface CreateEntryResult {
  entry?: CloudDriveFileRow
  conflict?: string
}

export async function createFolder(
  db: D1Database,
  userId: string,
  mountId: string,
  parent: CloudDriveFileRow,
  name: string,
  now: number,
): Promise<CreateEntryResult> {
  const nameFolded = foldName(name)
  if (await liveSibling(db, userId, mountId, parent.id, nameFolded)) {
    return { conflict: await availableName(db, userId, mountId, parent.id, name) }
  }
  const id = newId()
  const path = parent.path === '/' ? `/${name}` : `${parent.path}/${name}`
  try {
    await db.prepare(
      `INSERT INTO CloudDrive_files
         (id, user_id, mount_id, parent_id, kind, name, name_folded, name_initials, path,
          category, mime, size, etag, checksum, storage_kind, storage_key, metadata, color,
          starred_at, last_viewed_at, deleted_at, trash_batch, created_at, updated_at, uploaded_at, modified_at)
       VALUES (?, ?, ?, ?, 'folder', ?, ?, ?, ?, 'other', 'application/octet-stream', 0,
               NULL, NULL, 'r2', NULL, '{}', '', NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
    ).bind(id, userId, mountId, parent.id, name, nameFolded, initialsOf(name), path, now, now, now, now).run()
  } catch (error) {
    if (String(error).includes('UNIQUE')) {
      return { conflict: await availableName(db, userId, mountId, parent.id, name) }
    }
    throw error
  }
  return { entry: await getRowById(db, userId, mountId, id) ?? undefined }
}

/**
 * The row for a file the drive created itself, once its (empty) object is already in the bucket. The
 * caller mints the id and writes the object under it, because the storage key names that id; a
 * rejected name reports a conflict instead of writing a second row, and `UNIQUE` does the same later.
 */
export async function createFile(
  db: D1Database,
  userId: string,
  mountId: string,
  parent: CloudDriveFileRow,
  name: string,
  data: { id: string; category: CloudDriveCategory; mime: string; storageKey: string; etag: string },
  now: number,
): Promise<CreateEntryResult> {
  const nameFolded = foldName(name)
  if (await liveSibling(db, userId, mountId, parent.id, nameFolded)) {
    return { conflict: await availableName(db, userId, mountId, parent.id, name) }
  }
  const path = parent.path === '/' ? `/${name}` : `${parent.path}/${name}`
  try {
    await db.prepare(
      `INSERT INTO CloudDrive_files
         (id, user_id, mount_id, parent_id, kind, name, name_folded, name_initials, path,
          category, mime, size, etag, checksum, storage_kind, storage_key, metadata, color,
          starred_at, last_viewed_at, deleted_at, trash_batch, created_at, updated_at, uploaded_at, modified_at)
       VALUES (?, ?, ?, ?, 'file', ?, ?, ?, ?, ?, ?, 0, ?, NULL, 'r2', ?, '{}', '', NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
    ).bind(
      data.id, userId, mountId, parent.id, name, nameFolded, initialsOf(name), path,
      data.category, data.mime, data.etag, data.storageKey, now, now, now, now,
    ).run()
  } catch (error) {
    if (String(error).includes('UNIQUE')) {
      return { conflict: await availableName(db, userId, mountId, parent.id, name) }
    }
    throw error
  }
  return { entry: await getRowById(db, userId, mountId, data.id) ?? undefined }
}

export interface RenameResult {
  entry?: CloudDriveFileRow
  conflict?: string
  tooLarge?: boolean
}

export async function renameEntry(
  db: D1Database,
  userId: string,
  mountId: string,
  row: CloudDriveFileRow,
  name: string,
  now: number,
): Promise<RenameResult> {
  if (name === row.name) return { entry: row }
  if (await liveSibling(db, userId, mountId, row.parent_id, foldName(name), row.id)) {
    return { conflict: await availableName(db, userId, mountId, row.parent_id, name, row.id) }
  }

  const parentPath = parentPathOfEntry(row.path)
  const nextPath = parentPath === '/' ? `/${name}` : `${parentPath}/${name}`
  const statements: D1PreparedStatement[] = []
  if (row.kind === 'folder') {
    const descendants = await descendantCount(db, userId, mountId, row.path)
    if (descendants > MAX_DESCENDANTS) return { tooLarge: true }
    if (descendants > 0) statements.push(descendantPathUpdate(db, userId, mountId, row.path, nextPath, now))
  }
  statements.push(db.prepare(
    `UPDATE CloudDrive_files
        SET name = ?, name_folded = ?, name_initials = ?, path = ?, updated_at = ?
      WHERE user_id = ? AND mount_id = ? AND id = ?`,
  ).bind(name, foldName(name), initialsOf(name), nextPath, now, userId, mountId, row.id))
  statements.push(...dependentPathUpdates(db, userId, mountId, row.path, nextPath, now, row.kind === 'folder'))
  await db.batch(statements)
  return { entry: await getRowById(db, userId, mountId, row.id) ?? undefined }
}

export interface EntryFlags {
  starred?: boolean
  color?: string | null
  metadata?: Record<string, unknown>
}

/**
 * Record that a file was just opened. The recent-view page is ordered by this column, so a writer
 * it stays empty forever; only the read route knows a view actually happened.
 */
export async function markViewed(db: D1Database, userId: string, id: string, now: number): Promise<void> {
  await db.prepare(
    'UPDATE CloudDrive_files SET last_viewed_at = ?1 WHERE user_id = ?2 AND id = ?3 AND kind = ?4 AND deleted_at IS NULL',
  ).bind(now, userId, id, 'file').run()
}

export async function setEntryFlags(
  db: D1Database,
  userId: string,
  mountId: string,
  row: CloudDriveFileRow,
  flags: EntryFlags,
  now: number,
): Promise<CloudDriveFileRow> {
  const sets: string[] = []
  const params: unknown[] = []
  if (flags.starred !== undefined) {
    sets.push('starred_at = ?')
    params.push(flags.starred ? now : null)
  }
  if (flags.color !== undefined) {
    sets.push('color = ?')
    // `null` and the empty string both mean "no colour"; the route has already validated the rest.
    params.push(flags.color ? (organizerColorOrNull(flags.color) ?? '') : '')
  }
  if (flags.metadata !== undefined) {
    sets.push('metadata = ?')
    params.push(JSON.stringify(flags.metadata))
  }
  if (sets.length === 0) return row
  sets.push('updated_at = ?')
  params.push(now)
  await db.prepare(
    `UPDATE CloudDrive_files SET ${sets.join(', ')}
      WHERE user_id = ? AND mount_id = ? AND id = ?`,
  ).bind(...params, userId, mountId, row.id).run()
  return await getRowById(db, userId, mountId, row.id) ?? row
}
