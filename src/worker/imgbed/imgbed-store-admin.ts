/** Image bed upload sessions, sidebar, channel usage and admin queries. */
import type { ImgbedFile } from '@shared/imgbed/model'
import { setFileTags } from './imgbed-store-files'
import { rowToFile } from './imgbed-store-support'
import type { FileRow, FileScope } from './imgbed-store-support'
export interface ChannelUsageRow {
  channel: string
  channelName: string
  channelId: string
  count: number
  usedMB: number
}

export interface ImgbedUploadPartRow {
  index: number
  partNumber: number | null
  etag: string | null
  fileId: string | null
  messageId: string | null
  size: number
}

export async function upsertUploadPart(db: D1Database, sessionId: string, part: ImgbedUploadPartRow): Promise<void> {
  await db.prepare(
    `INSERT INTO imgbed_upload_parts (session_id, part_index, part_number, etag, file_id, message_id, size, created_at)
     VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
     ON CONFLICT(session_id, part_index) DO UPDATE SET
       part_number=excluded.part_number, etag=excluded.etag, file_id=excluded.file_id,
       message_id=excluded.message_id, size=excluded.size, created_at=excluded.created_at`,
  ).bind(sessionId, part.index, part.partNumber, part.etag, part.fileId, part.messageId, part.size, Date.now()).run()
}

export async function listUploadParts(db: D1Database, sessionId: string): Promise<ImgbedUploadPartRow[]> {
  const { results } = await db.prepare(
    `SELECT part_index AS idx, part_number AS partNumber, etag, file_id AS fileId,
            message_id AS messageId, size
       FROM imgbed_upload_parts WHERE session_id = ?1 ORDER BY part_index`,
  ).bind(sessionId).all<{ idx: number; partNumber: number | null; etag: string | null; fileId: string | null; messageId: string | null; size: number }>()
  return (results ?? []).map((row) => ({
    index: Number(row.idx), partNumber: row.partNumber === null ? null : Number(row.partNumber),
    etag: row.etag, fileId: row.fileId, messageId: row.messageId, size: Number(row.size),
  }))
}

export async function deleteUploadParts(db: D1Database, sessionId: string): Promise<void> {
  await db.prepare('DELETE FROM imgbed_upload_parts WHERE session_id = ?1').bind(sessionId).run()
}

export async function setFileFlags(
  db: D1Database,
  ids: readonly string[],
  flags: { favorite?: boolean; pinned?: boolean },
  scope?: FileScope,
): Promise<{ updated: number; results: { id: string; ok: boolean }[] }> {
  const now = Date.now()
  const sets: string[] = []
  const values: number[] = []
  if (typeof flags.favorite === 'boolean') { values.push(flags.favorite ? 1 : 0); sets.push(`favorite = ?${values.length}`) }
  if (typeof flags.pinned === 'boolean') { values.push(flags.pinned ? 1 : 0); sets.push(`pinned = ?${values.length}`) }
  if (!sets.length) return { updated: 0, results: ids.map((id) => ({ id, ok: false })) }
  const nowIndex = values.length + 1
  const ownerClause = scope?.userId === undefined ? '' : ` AND uploader_id = ?${nowIndex + 2}`
  const statements = ids.map((id) => db.prepare(
    `UPDATE imgbed_files SET ${sets.join(', ')}, updated_at = ?${nowIndex} WHERE id = ?${nowIndex + 1} AND deleted_at IS NULL${ownerClause}`,
  ).bind(...values, now, id, ...(scope?.userId === undefined ? [] : [scope.userId])))
  if (!statements.length) return { updated: 0, results: [] }
  const results = await db.batch(statements)
  const items = ids.map((id, index) => ({ id, ok: (results[index]?.meta.changes ?? 0) > 0 }))
  return { updated: items.filter((item) => item.ok).length, results: items }
}

export interface ImgbedSidebarData {
  counts: { all: number; favorite: number; pinned: number; images: number; videos: number; audios: number; other: number }
  channels: { channel: string; channelName: string; channelId: string; count: number }[]
  tags: { tag: string; count: number }[]
  activity: { date: string; count: number }[]
}

export async function getSidebarData(
  db: D1Database,
  options: { timezoneOffset?: number; days?: number } = {},
  scope?: FileScope,
): Promise<ImgbedSidebarData> {
  const ownerClause = scope?.userId === undefined ? '' : ' AND uploader_id = ?'
  const ownerBinds = scope?.userId === undefined ? [] : [scope.userId]
  const offset = Math.max(-840, Math.min(840, Math.trunc(options.timezoneOffset ?? 0)))
  const days = Math.max(7, Math.min(366, Math.trunc(options.days ?? 90)))
  const cutoff = Date.now() - days * 86_400_000
  const counts = await db.prepare(
    `SELECT category, COUNT(*) AS n, SUM(favorite) AS favorite, SUM(pinned) AS pinned
       FROM imgbed_files WHERE deleted_at IS NULL${ownerClause} GROUP BY category`,
  ).bind(...ownerBinds).all<{ category: string; n: number; favorite: number; pinned: number }>()
  const channelRows = await db.prepare(
    `SELECT channel, channel_name AS channelName, channel_id AS channelId, COUNT(*) AS n
       FROM imgbed_files WHERE deleted_at IS NULL${ownerClause} GROUP BY channel, channel_name, channel_id ORDER BY n DESC, channel, channel_name, channel_id`,
  ).bind(...ownerBinds).all<{ channel: string; channelName: string; channelId: string; n: number }>()
  const tagRows = await db.prepare(
    `SELECT tag, COUNT(*) AS n FROM imgbed_file_tags t
      JOIN imgbed_files f ON f.id = t.file_id AND f.deleted_at IS NULL AND (?1 IS NULL OR f.uploader_id = ?1)
      GROUP BY tag ORDER BY n DESC, tag LIMIT 1000`,
  ).bind(scope?.userId ?? null).all<{ tag: string; n: number }>()
  const activityRows = await db.prepare(
    `SELECT strftime('%Y-%m-%d', (created_at + ?1 * 60000) / 1000, 'unixepoch') AS day, COUNT(*) AS n
       FROM imgbed_files WHERE deleted_at IS NULL${ownerClause} AND created_at >= ?${ownerBinds.length + 2} GROUP BY day ORDER BY day`,
  ).bind(offset, ...ownerBinds, cutoff).all<{ day: string; n: number }>()
  let total = 0
  let favorite = 0
  let pinned = 0
  let images = 0
  let videos = 0
  let audios = 0
  for (const row of counts.results ?? []) {
    total += Number(row.n)
    favorite += Number(row.favorite ?? 0)
    pinned += Number(row.pinned ?? 0)
    if (row.category === 'images') images += Number(row.n)
    else if (row.category === 'videos') videos += Number(row.n)
    else if (row.category === 'audios') audios += Number(row.n)
  }
  return {
    counts: {
      all: total,
      favorite,
      pinned,
      images, videos, audios,
      other: Math.max(0, total - images - videos - audios),
    },
    channels: (channelRows.results ?? []).map((row) => ({ channel: row.channel, channelName: row.channelName, channelId: row.channelId, count: Number(row.n) })),
    tags: (tagRows.results ?? []).map((row) => ({ tag: row.tag, count: Number(row.n) })),
    activity: (activityRows.results ?? []).map((row) => ({ date: row.day, count: Number(row.n) })),
  }
}

export async function getChannelUsage(db: D1Database, scope?: FileScope): Promise<ChannelUsageRow[]> {
  const ownerClause = scope?.userId === undefined ? '' : ' WHERE uploader_id = ?'
  const { results } = await db.prepare(
    `SELECT channel, channel_name AS channelName, channel_id AS channelId, COUNT(*) AS count,
            COALESCE(SUM(file_size_bytes), 0) / 1048576.0 AS usedMB
       FROM imgbed_files${ownerClause} GROUP BY channel, channel_name, channel_id ORDER BY channel, channel_name, channel_id`,
  ).bind(...(scope?.userId === undefined ? [] : [scope.userId])).all<ChannelUsageRow>()
  return (results ?? []).map((row) => ({ ...row, channelId: row.channelId ?? '' }))
}

export async function customerRows(db: D1Database, start: number, count: number): Promise<{
  ip: string; address: string; count: number; lastUploadAt: number
}[]> {
  const { results } = await db.prepare(
    `SELECT upload_ip AS ip,
            COALESCE(MAX(NULLIF(upload_address, '')), '') AS address,
            COUNT(*) AS n, MAX(created_at) AS lastUploadAt
       FROM imgbed_files WHERE upload_ip IS NOT NULL AND upload_ip <> '' AND deleted_at IS NULL
       GROUP BY upload_ip ORDER BY n DESC, upload_ip ASC LIMIT ?1 OFFSET ?2`,
  ).bind(count, start).all<{ ip: string; address: string; n: number; lastUploadAt: number }>()
  return (results ?? []).map((row) => ({ ip: row.ip, address: row.address, count: row.n, lastUploadAt: row.lastUploadAt }))
}

export async function filesByIp(db: D1Database, ip: string, start: number, count: number): Promise<{
  files: ImgbedFile[]; total: number
}> {
  const total = await db.prepare('SELECT COUNT(*) AS n FROM imgbed_files WHERE upload_ip = ?1 AND deleted_at IS NULL')
    .bind(ip).first<{ n: number }>()
  const { results } = await db.prepare(
    'SELECT * FROM imgbed_files WHERE upload_ip = ?1 AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?2 OFFSET ?3',
  ).bind(ip, count, start).all<FileRow>()
  return { files: (results ?? []).map((row) => rowToFile(row)), total: Number(total?.n ?? 0) }
}

export async function renameFileRow(
  db: D1Database,
  oldId: string,
  newId: string,
  objectKey: string,
  updatedAt = Date.now(),
): Promise<void> {
  const directory = newId.includes('/') ? newId.slice(0, newId.lastIndexOf('/') + 1) : ''
  await db.batch([
    db.prepare(
      'UPDATE imgbed_files SET id = ?2, object_key = ?3, directory = ?4, updated_at = ?5 WHERE id = ?1',
    ).bind(oldId, newId, objectKey, directory, updatedAt),
    db.prepare('UPDATE imgbed_file_tags SET file_id = ?2 WHERE file_id = ?1').bind(oldId, newId),
    db.prepare('UPDATE imgbed_share_tokens SET file_id = ?2 WHERE file_id = ?1').bind(oldId, newId),
    db.prepare('UPDATE imgbed_album_files SET file_id = ?2 WHERE file_id = ?1').bind(oldId, newId),
  ])
}

export async function allDirectories(db: D1Database, scope?: FileScope): Promise<string[]> {
  const ownerClause = scope?.userId === undefined ? '' : ' AND uploader_id = ?'
  const { results } = await db.prepare(`SELECT DISTINCT directory FROM imgbed_files WHERE directory <> '' AND deleted_at IS NULL${ownerClause}`)
    .bind(...(scope?.userId === undefined ? [] : [scope.userId])).all<{ directory: string }>()
  return (results ?? []).map((row) => row.directory)
}

export async function replaceFileTags(db: D1Database, id: string, tags: string[]): Promise<void> {
  await setFileTags(db, id, tags)
}
