/** Image bed file writes, deletion, trash, access and tagging. */
import { categoryFor } from '@shared/imgbed/model'
import type { ImgbedFile, ImgbedPart } from '@shared/imgbed/model'
import { rowToFile } from './imgbed-store-support'
export { getFileTags } from './imgbed-store-support'
import type { FileRow, FileScope } from './imgbed-store-support'
export interface InsertFileInput {
  id: string
  objectKey: string
  thumbnailKey?: string
  fileName: string
  fileType: string
  category?: string
  sizeBytes: number
  sha256?: string | null
  width: number | null
  height: number | null
  uploadIp: string | null
  uploadAddress: string | null
  listType?: string
  label?: string
  source: string
  externalLink?: string | null
  channel: string
  channelName: string
  channelId: string
  isChunked?: boolean
  parts?: ImgbedPart[] | null
  uploaderId: string | null
  galleryPublished?: boolean
  viewCount?: number
  bandwidthBytes?: number
  createdAt: number
}

export async function insertFile(db: D1Database, file: InsertFileInput): Promise<void> {
  const directory = file.id.includes('/') ? file.id.slice(0, file.id.lastIndexOf('/') + 1) : ''
  await db.prepare(
    `INSERT INTO imgbed_files (
       id, object_key, file_name, file_type, category, thumbnail_key, file_size_bytes, sha256, width, height, upload_ip,
       upload_address, list_type, label, directory, source, external_link, channel, channel_name, channel_id,
       is_chunked, parts, uploader_id, gallery_published, view_count, bandwidth_bytes, created_at, updated_at
     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27,?27)
     ON CONFLICT(id) DO UPDATE SET
       object_key=excluded.object_key, file_name=excluded.file_name, file_type=excluded.file_type, category=excluded.category,
       thumbnail_key=excluded.thumbnail_key, file_size_bytes=excluded.file_size_bytes, sha256=excluded.sha256, width=excluded.width, height=excluded.height,
       upload_ip=excluded.upload_ip, upload_address=excluded.upload_address,
       list_type=excluded.list_type, label=excluded.label, directory=excluded.directory,
       source=excluded.source, external_link=excluded.external_link, channel=excluded.channel,
       channel_name=excluded.channel_name, channel_id=excluded.channel_id,
       is_chunked=excluded.is_chunked, parts=excluded.parts,
       uploader_id=excluded.uploader_id, gallery_published=excluded.gallery_published, view_count=excluded.view_count, bandwidth_bytes=excluded.bandwidth_bytes,
       deleted_at=NULL, updated_at=excluded.updated_at`,
  ).bind(
    file.id, file.objectKey, file.fileName, file.fileType, file.category ?? categoryFor(file.fileType, file.fileName), file.thumbnailKey ?? '', file.sizeBytes, file.sha256 ?? null, file.width, file.height,
    file.uploadIp, file.uploadAddress, file.listType ?? 'None', file.label ?? 'None', directory,
    file.source, file.externalLink ?? null, file.channel, file.channelName, file.channelId,
    file.isChunked ? 1 : 0, file.parts ? JSON.stringify(file.parts) : null, file.uploaderId, file.galleryPublished === false ? 0 : 1,
    file.viewCount ?? 0, file.bandwidthBytes ?? 0, file.createdAt,
  ).run()
}

export async function restoreFileState(
  db: D1Database,
  id: string,
  state: { createdAt: number; updatedAt: number; favorite: boolean; pinned: boolean; deletedAt: number | null },
): Promise<void> {
  await db.prepare(
    'UPDATE imgbed_files SET created_at = ?2, updated_at = ?3, favorite = ?4, pinned = ?5, deleted_at = ?6 WHERE id = ?1',
  ).bind(id, state.createdAt, state.updatedAt, state.favorite ? 1 : 0, state.pinned ? 1 : 0, state.deletedAt).run()
}

export async function updateFileMetadata(
  db: D1Database,
  id: string,
  patch: { fileName?: string; fileType?: string; listType?: string; label?: string },
): Promise<void> {
  const sets: string[] = ['updated_at = ?2']
  const binds: unknown[] = [id, Date.now()]
  let index = 3
  if (patch.fileName !== undefined) { sets.push(`file_name = ?${index++}`); binds.push(patch.fileName) }
  if (patch.fileType !== undefined) { sets.push(`file_type = ?${index++}`); binds.push(patch.fileType) }
  if (patch.listType !== undefined) { sets.push(`list_type = ?${index++}`); binds.push(patch.listType) }
  if (patch.label !== undefined) { sets.push(`label = ?${index++}`); binds.push(patch.label) }
  await db.prepare(`UPDATE imgbed_files SET ${sets.join(', ')} WHERE id = ?1 AND deleted_at IS NULL`)
    .bind(...binds as [unknown, ...unknown[]]).run()
}

export async function deleteFileRows(db: D1Database, ids: readonly string[]): Promise<void> {
  if (!ids.length) return
  const statements: D1PreparedStatement[] = []
  for (let offset = 0; offset < ids.length; offset += 90) {
    const chunk = ids.slice(offset, offset + 90)
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(',')
    statements.push(db.prepare(`DELETE FROM imgbed_file_tags WHERE file_id IN (${placeholders})`).bind(...chunk))
    statements.push(db.prepare(`DELETE FROM imgbed_share_tokens WHERE file_id IN (${placeholders})`).bind(...chunk))
    statements.push(db.prepare(`DELETE FROM imgbed_album_files WHERE file_id IN (${placeholders})`).bind(...chunk))
    statements.push(db.prepare(`UPDATE imgbed_albums SET cover_file_id = NULL WHERE cover_file_id IN (${placeholders})`).bind(...chunk))
    statements.push(db.prepare(`DELETE FROM imgbed_files WHERE id IN (${placeholders})`).bind(...chunk))
  }
  await db.batch(statements)
}

export async function deleteFileRow(db: D1Database, id: string): Promise<void> {
  await deleteFileRows(db, [id])
}

export async function softDeleteFiles(db: D1Database, ids: readonly string[], now = Date.now()): Promise<number> {
  const unique = [...new Set(ids)]
  let deleted = 0
  for (let offset = 0; offset < unique.length; offset += 90) {
    const chunk = unique.slice(offset, offset + 90)
    const placeholders = chunk.map((_, index) => `?${index + 2}`).join(',')
    const results = await db.batch([
      db.prepare(
        `UPDATE imgbed_files SET deleted_at = ?1, updated_at = ?1 WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
      ).bind(now, ...chunk),
      db.prepare(
        `UPDATE imgbed_albums SET cover_file_id = NULL, updated_at = ?1 WHERE cover_file_id IN (${placeholders})`,
      ).bind(now, ...chunk),
    ])
    deleted += results[0]?.meta.changes ?? 0
  }
  return deleted
}

export async function restoreTrashFiles(db: D1Database, ids: readonly string[], now = Date.now()): Promise<number> {
  const unique = [...new Set(ids)]
  let restored = 0
  for (let offset = 0; offset < unique.length; offset += 90) {
    const chunk = unique.slice(offset, offset + 90)
    const placeholders = chunk.map((_, index) => `?${index + 2}`).join(',')
    const result = await db.prepare(
      `UPDATE imgbed_files SET deleted_at = NULL, updated_at = ?1 WHERE id IN (${placeholders}) AND deleted_at IS NOT NULL`,
    ).bind(now, ...chunk).run()
    restored += result.meta.changes ?? 0
  }
  return restored
}

export async function expiredTrashFiles(db: D1Database, cutoff: number, limit: number): Promise<ImgbedFile[]> {
  const { results } = await db.prepare(
    `SELECT * FROM imgbed_files WHERE deleted_at IS NOT NULL AND deleted_at < ?1 ORDER BY deleted_at, id LIMIT ?2`,
  ).bind(cutoff, limit).all<FileRow>()
  return (results ?? []).map((row) => rowToFile(row))
}

export async function recordFileAccess(db: D1Database, id: string, views: number, bandwidthBytes: number, createdAt: number): Promise<void> {
  await db.prepare(
    `UPDATE imgbed_files
       SET view_count = view_count + ?2, bandwidth_bytes = bandwidth_bytes + ?3
     WHERE id = ?1 AND deleted_at IS NULL AND created_at = ?4`,
  ).bind(id, views, bandwidthBytes, createdAt).run()
}


export async function setFileTags(db: D1Database, id: string, tags: string[]): Promise<void> {
  const now = Date.now()
  const statements = [db.prepare('DELETE FROM imgbed_file_tags WHERE file_id = ?1').bind(id)]
  for (const tag of tags) {
    statements.push(db.prepare('INSERT INTO imgbed_file_tags (file_id, tag, created_at) VALUES (?1, ?2, ?3)')
      .bind(id, tag, now))
  }
  statements.push(db.prepare('UPDATE imgbed_files SET updated_at = ?2 WHERE id = ?1').bind(id, now))
  await db.batch(statements)
}

export async function addFileTags(db: D1Database, id: string, tags: string[]): Promise<void> {
  const now = Date.now()
  const statements = tags.map((tag) => db.prepare('INSERT OR IGNORE INTO imgbed_file_tags (file_id, tag, created_at) VALUES (?1, ?2, ?3)')
    .bind(id, tag, now))
  statements.push(db.prepare('UPDATE imgbed_files SET updated_at = ?2 WHERE id = ?1').bind(id, now))
  await db.batch(statements)
}

export async function removeFileTags(db: D1Database, id: string, tags: string[]): Promise<void> {
  const now = Date.now()
  const statements = tags.map((tag) => db.prepare('DELETE FROM imgbed_file_tags WHERE file_id = ?1 AND tag = ?2').bind(id, tag))
  statements.push(db.prepare('UPDATE imgbed_files SET updated_at = ?2 WHERE id = ?1').bind(id, now))
  await db.batch(statements)
}

export async function autocompleteTags(db: D1Database, prefix: string, limit: number, scope?: FileScope): Promise<string[]> {
  const ownerClause = scope?.userId === undefined ? '' : ' AND f.uploader_id = ?1'
  const { results } = await db.prepare(
    `SELECT t.tag, COUNT(*) AS n FROM imgbed_file_tags t
      JOIN imgbed_files f ON f.id = t.file_id AND f.deleted_at IS NULL${ownerClause}
      WHERE t.tag LIKE ?${scope?.userId === undefined ? 1 : 2} ESCAPE '\\'
      GROUP BY t.tag ORDER BY n DESC, t.tag LIMIT ?${scope?.userId === undefined ? 2 : 3}`,
  ).bind(...(scope?.userId === undefined ? [] : [scope.userId]), `${prefix.replace(/[%_\\]/g, '\\$&')}%`, limit).all<{ tag: string; n: number }>()
  return results.map((row) => row.tag)
}

export function fileTypeCondition(category: string, bind: (value: unknown) => string): string {
  if (category === 'image') return `f.category = ${bind('images')}`
  if (category === 'video') return `f.category = ${bind('videos')}`
  if (category === 'audio') return `f.category = ${bind('audios')}`
  if (category === 'other') return `f.category NOT IN (${bind('images')}, ${bind('videos')}, ${bind('audios')})`
  return '1 = 1'
}
