/** Shared image bed rows, settings and lookup helpers. */
import { IMGBED_SETTINGS_DEFAULTS, type ImgbedSettingsMap } from '@shared/imgbed/settings'
import type { ImgbedFile, ImgbedPart } from '@shared/imgbed/model'
export interface FileScope {
  userId?: string
}

export interface FileRow {
  id: string
  object_key: string
  thumbnail_key: string
  file_name: string
  file_type: string
  category: string
  file_size_bytes: number
  sha256: string | null
  width: number | null
  height: number | null
  upload_ip: string | null
  upload_address: string | null
  list_type: string
  label: string
  directory: string
  source: string
  external_link: string | null
  channel: string
  channel_name: string
  channel_id: string
  is_chunked: number
  parts: string | null
  uploader_id: string | null
  favorite: number
  pinned: number
  gallery_published: number
  deleted_at: number | null
  view_count: number
  bandwidth_bytes: number
  created_at: number
  updated_at: number
}

export function rowToFile(row: FileRow, tags: string[] = []): ImgbedFile {
  let parts: ImgbedPart[] | null = null
  if (row.parts) {
    try { parts = JSON.parse(row.parts) as ImgbedPart[] } catch { throw new Error('invalid_imgbed_parts') }
  }
  return {
    id: row.id,
    objectKey: row.object_key,
    thumbnailKey: row.thumbnail_key,
    fileName: row.file_name,
    fileType: row.file_type,
    category: row.category as ImgbedFile['category'],
    sizeBytes: row.file_size_bytes,
    sha256: row.sha256,
    width: row.width,
    height: row.height,
    uploadIp: row.upload_ip,
    uploadAddress: row.upload_address,
    listType: row.list_type === 'White' || row.list_type === 'Block' ? row.list_type : 'None',
    label: row.label === 'adult' || row.label === 'teen' || row.label === 'everyone' ? row.label : 'None',
    directory: row.directory,
    source: row.source === 'external' || row.source === 'webdav' ? row.source : row.source as ImgbedFile['source'],
    externalLink: row.external_link,
    channel: row.channel,
    channelName: row.channel_name,
    channelId: row.channel_id,
    isChunked: row.is_chunked === 1,
    parts,
    uploaderId: row.uploader_id,
    favorite: row.favorite === 1,
    pinned: row.pinned === 1,
    galleryPublished: row.gallery_published !== 0,
    deletedAt: row.deleted_at,
    viewCount: Number(row.view_count),
    bandwidthBytes: Number(row.bandwidth_bytes),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    tags,
  }
}

export function mergeSettingValue(base: unknown, patch: Record<string, unknown>): unknown {
  const out: Record<string, unknown> = base && typeof base === 'object' && !Array.isArray(base) ? { ...(base as Record<string, unknown>) } : {}
  for (const [key, value] of Object.entries(patch)) {
    const current = out[key]
    out[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? mergeSettingValue(current, value as Record<string, unknown>)
      : value
  }
  return out
}

export async function getSettingsGroup<K extends keyof ImgbedSettingsMap>(
  db: D1Database,
  group: K,
): Promise<ImgbedSettingsMap[K]> {
  const row = await db.prepare('SELECT value FROM imgbed_settings WHERE key = ?1')
    .bind(group).first<{ value: string }>()
  const defaults = IMGBED_SETTINGS_DEFAULTS[group]
  if (!row?.value) return structuredClone(defaults)
  try {
    const parsed = JSON.parse(row.value) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return structuredClone(defaults)
    return mergeSettingValue(structuredClone(defaults), parsed as Record<string, unknown>) as ImgbedSettingsMap[K]
  } catch {
    throw new Error('invalid_imgbed_settings_json')
  }
}

export async function saveSettingsGroup(
  db: D1Database,
  group: keyof ImgbedSettingsMap,
  value: unknown,
): Promise<void> {
  await db.prepare(
    `INSERT INTO imgbed_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(group, JSON.stringify(value), Date.now()).run()
}

export async function getSecretRow<T>(db: D1Database, key: string): Promise<T | null> {
  const row = await db.prepare('SELECT value FROM imgbed_settings WHERE key = ?1')
    .bind(key).first<{ value: string }>()
  if (!row?.value) return null
  try { return JSON.parse(row.value) as T } catch { throw new Error('invalid_imgbed_secret_json') }
}

export async function saveSecretRow(db: D1Database, key: string, value: unknown): Promise<void> {
  await db.prepare(
    `INSERT INTO imgbed_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(key, JSON.stringify(value), Date.now()).run()
}

export async function fileExists(db: D1Database, id: string): Promise<boolean> {
  const row = await db.prepare('SELECT 1 AS found FROM imgbed_files WHERE id = ?1').bind(id).first<{ found: number }>()
  return Boolean(row?.found)
}

export async function getFileRow(db: D1Database, id: string): Promise<FileRow | null> {
  return await db.prepare('SELECT * FROM imgbed_files WHERE id = ?1').bind(id).first<FileRow>()
}

export async function findActiveFileBySha256(db: D1Database, sizeBytes: number, sha256: string, scope?: FileScope): Promise<ImgbedFile | null> {
  const ownerClause = scope?.userId === undefined ? '' : ' AND uploader_id = ?3'
  const row = await db.prepare(
    `SELECT * FROM imgbed_files
     WHERE sha256 = ?1 AND file_size_bytes = ?2 AND object_key != '' AND list_type != 'Block' AND deleted_at IS NULL${ownerClause}
     ORDER BY created_at DESC, id DESC LIMIT 1`,
  ).bind(sha256, sizeBytes, ...(scope?.userId === undefined ? [] : [scope.userId])).first<FileRow>()
  return row ? rowToFile(row) : null
}

export async function getFile(db: D1Database, id: string, includeDeleted = false, scope?: FileScope): Promise<ImgbedFile | null> {
  const row = await getFileRow(db, id)
  if (!row || (!includeDeleted && row.deleted_at !== null)) return null
  if (scope?.userId !== undefined && row.uploader_id !== scope.userId) return null
  const tags = await getFileTags(db, id)
  return rowToFile(row, tags)
}

export async function tagsByFile(db: D1Database, ids: readonly string[]): Promise<Map<string, string[]>> {
  const tags = new Map<string, string[]>()
  for (let offset = 0; offset < ids.length; offset += 90) {
    const chunk = ids.slice(offset, offset + 90)
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(',')
    const { results } = await db.prepare(
      `SELECT file_id, tag FROM imgbed_file_tags WHERE file_id IN (${placeholders}) ORDER BY tag`,
    ).bind(...chunk).all<{ file_id: string; tag: string }>()
    for (const row of results ?? []) {
      const list = tags.get(row.file_id) ?? []
      list.push(row.tag)
      tags.set(row.file_id, list)
    }
  }
  return tags
}

export async function getFilesByIds(db: D1Database, ids: readonly string[], includeDeleted = false, scope?: FileScope): Promise<ImgbedFile[]> {
  const unique = [...new Set(ids)]
  const rows: FileRow[] = []
  for (let offset = 0; offset < unique.length; offset += 90) {
    const chunk = unique.slice(offset, offset + 90)
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(',')
    const deletedClause = includeDeleted ? '' : ' AND deleted_at IS NULL'
    const ownerClause = scope?.userId === undefined ? '' : ` AND uploader_id = ?${chunk.length + 1}`
    const binds = scope?.userId === undefined ? [...chunk] : [...chunk, scope.userId]
    const { results } = await db.prepare(`SELECT * FROM imgbed_files WHERE id IN (${placeholders})${deletedClause}${ownerClause}`).bind(...binds).all<FileRow>()
    rows.push(...(results ?? []))
  }
  const tags = await tagsByFile(db, rows.map((row) => row.id))
  return rows.map((row) => rowToFile(row, tags.get(row.id) ?? []))
}

export async function listFilesForBackup(
  db: D1Database,
  after: { createdAt: number; id: string } | null,
  count = 500,
): Promise<ImgbedFile[]> {
  const rows = after
    ? await db.prepare(
      `SELECT * FROM imgbed_files
       WHERE created_at < ?1 OR (created_at = ?1 AND id < ?2)
       ORDER BY created_at DESC, id DESC LIMIT ?3`,
    ).bind(after.createdAt, after.id, count).all<FileRow>()
    : await db.prepare('SELECT * FROM imgbed_files ORDER BY created_at DESC, id DESC LIMIT ?1').bind(count).all<FileRow>()
  const tags = await tagsByFile(db, (rows.results ?? []).map((row) => row.id))
  return (rows.results ?? []).map((row) => rowToFile(row, tags.get(row.id) ?? []))
}

export async function getFileTags(db: D1Database, id: string): Promise<string[]> {
  const { results } = await db.prepare('SELECT tag FROM imgbed_file_tags WHERE file_id = ?1 ORDER BY tag')
    .bind(id).all<{ tag: string }>()
  return results.map((row) => row.tag)
}
