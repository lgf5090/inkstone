/** Image bed filtering, sorting and paginated listing. */
import type { ImgbedListQuery, ImgbedListResult } from '@shared/imgbed/model'
import { fileTypeCondition } from './imgbed-store-files'
import { rowToFile } from './imgbed-store-support'
import type { FileRow, FileScope } from './imgbed-store-support'
export function normalizeDirectory(input: string | undefined): string {
  let dir = String(input ?? '').replace(/\.\./g, '_').replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (dir.startsWith('/')) dir = dir.slice(1)
  if (dir && !dir.endsWith('/')) dir += '/'
  return dir
}

export function likePrefix(value: string): string {
  return `${value.replace(/[\\%_]/g, '\\$&')}%`
}

export interface SqlParts {
  where: string
  binds: unknown[]
}

export function buildListWhere(query: ImgbedListQuery, dirPrefix: string, includeDirectory: boolean, scope?: FileScope): SqlParts {
  const clauses: string[] = [query.deleted === true ? 'f.deleted_at IS NOT NULL' : 'f.deleted_at IS NULL']
  const binds: unknown[] = []
  const bind = (value: unknown) => { binds.push(value); return `?${binds.length}` }
  if (scope?.userId !== undefined) clauses.push(`f.uploader_id = ${bind(scope.userId)}`)

  if (includeDirectory) {
    if (dirPrefix) clauses.push(`f.directory LIKE ${bind(likePrefix(dirPrefix))} ESCAPE '\\'`)
    else clauses.push('1 = 1')
  }
  const search = String(query.search ?? '').trim().toLowerCase()
  if (search) {
    if (search.startsWith('#')) {
      const tagPattern = `%${search.slice(1).replace(/[%_\\]/g, '\\$&')}%`
      clauses.push(`EXISTS (SELECT 1 FROM imgbed_file_tags st WHERE st.file_id = f.id AND lower(st.tag) LIKE ${bind(tagPattern)} ESCAPE '\\')`)
    } else if (Array.from(search).length >= 3) {
      clauses.push(`f.rowid IN (SELECT rowid FROM imgbed_files_fts WHERE imgbed_files_fts MATCH ${bind(`"${search.replace(/"/g, '""')}"`)})`)
    } else {
      const pattern = `%${search.replace(/[%_\\]/g, '\\$&')}%`
      clauses.push(`(lower(f.file_name) LIKE ${bind(pattern)} ESCAPE '\\' OR lower(f.id) LIKE ${bind(pattern)} ESCAPE '\\' OR EXISTS (SELECT 1 FROM imgbed_file_tags st WHERE st.file_id = f.id AND lower(st.tag) LIKE ${bind(pattern)} ESCAPE '\\'))`)
    }
  }
  if (query.favorite === true) clauses.push('f.favorite = 1')
  if (query.pinned === true) clauses.push('f.pinned = 1')
  if (query.galleryPublishedOnly === true || query.published === true) clauses.push('f.gallery_published = 1')
  if (query.published === false) clauses.push('f.gallery_published = 0')
  if (query.shared === true) clauses.push(`EXISTS (SELECT 1 FROM imgbed_share_tokens sh WHERE sh.file_id = f.id AND sh.revoked_at IS NULL AND (sh.expires_at IS NULL OR sh.expires_at > CAST(strftime('%s','now') AS INTEGER) * 1000))`)
  if (query.untagged === true) clauses.push('NOT EXISTS (SELECT 1 FROM imgbed_file_tags ut WHERE ut.file_id = f.id)')
  if (query.duplicate === true) clauses.push("f.sha256 IS NOT NULL AND f.sha256 <> '' AND EXISTS (SELECT 1 FROM imgbed_files du WHERE du.sha256 = f.sha256 AND du.id <> f.id AND du.deleted_at IS NULL)")
  if (typeof query.minSizeBytes === 'number' && Number.isFinite(query.minSizeBytes)) clauses.push(`f.file_size_bytes >= ${bind(Math.max(0, query.minSizeBytes))}`)
  if (query.albumId) clauses.push(`EXISTS (SELECT 1 FROM imgbed_album_files af WHERE af.album_id = ${bind(query.albumId)} AND af.file_id = f.id)`)
  const tagPrefix = String(query.tagPrefix ?? '').trim()
  if (tagPrefix) {
    const tagPattern = `${tagPrefix.replace(/[%_\\]/g, '\\$&')}/%`
    clauses.push(`EXISTS (SELECT 1 FROM imgbed_file_tags pt WHERE pt.file_id = f.id AND (pt.tag = ${bind(tagPrefix)} OR pt.tag LIKE ${bind(tagPattern)} ESCAPE '\\'))`)
  }
  if (typeof query.createdFrom === 'number' && Number.isFinite(query.createdFrom)) clauses.push(`f.created_at >= ${bind(query.createdFrom)}`)
  if (typeof query.createdTo === 'number' && Number.isFinite(query.createdTo)) clauses.push(`f.created_at <= ${bind(query.createdTo)}`)
  const listTypes = (query.listType ?? []).filter(Boolean)
  if (listTypes.length) {
    const parts = listTypes.map((type) => {
      if (type === 'None') return `(f.list_type IS NULL OR f.list_type = '' OR f.list_type = 'None')`
      return `f.list_type = ${bind(type)}`
    })
    clauses.push(`(${parts.join(' OR ')})`)
  }
  const access = (query.accessStatus ?? []).filter(Boolean)
  if (access.length) {
    const parts = access.map((status) => status === 'blocked'
      ? `(f.list_type = 'Block' OR (f.label = 'adult' AND f.list_type <> 'White'))`
      : `NOT (f.list_type = 'Block' OR (f.label = 'adult' AND f.list_type <> 'White'))`)
    clauses.push(`(${parts.join(' OR ')})`)
  }
  const labels = (query.label ?? []).filter(Boolean)
  if (labels.length) {
    const parts = labels.map((label) => label === 'normal'
      ? `(f.label IS NULL OR f.label = '' OR f.label = 'None' OR f.label = 'everyone')`
      : `f.label = ${bind(label)}`)
    clauses.push(`(${parts.join(' OR ')})`)
  }
  const types = (query.fileType ?? []).filter(Boolean)
  if (types.length) clauses.push(`(${types.map((type) => fileTypeCondition(type, bind)).join(' OR ')})`)
  const channels = (query.channel ?? []).filter(Boolean)
  if (channels.length) clauses.push(`lower(f.channel) IN (${channels.map((value) => bind(value.toLowerCase())).join(', ')})`)
  const channelNames = (query.channelName ?? []).filter(Boolean)
  if (channelNames.length) {
    const parts = channelNames.map((value) => {
      const separator = value.indexOf(':')
      if (separator > 0) {
        const type = value.slice(0, separator)
        const name = value.slice(separator + 1)
        return `(f.channel = ${bind(type)} AND f.channel_name = ${bind(name)})`
      }
      return `f.channel_name = ${bind(value)}`
    })
    clauses.push(`(${parts.join(' OR ')})`)
  }
  for (const tag of query.includeTags ?? []) {
    clauses.push(`EXISTS (SELECT 1 FROM imgbed_file_tags t WHERE t.file_id = f.id AND t.tag = ${bind(tag)})`)
  }
  for (const tag of query.excludeTags ?? []) {
    clauses.push(`NOT EXISTS (SELECT 1 FROM imgbed_file_tags t WHERE t.file_id = f.id AND t.tag = ${bind(tag)})`)
  }
  return { where: clauses.length ? clauses.join(' AND ') : '1 = 1', binds }
}

export function sortSql(query: ImgbedListQuery): string {
  const field = query.sort === 'size' ? 'f.file_size_bytes'
    : query.sort === 'deletedAt' ? 'f.deleted_at'
      : query.sort === 'rawName' ? 'f.id'
      : query.sort === 'fileName' ? 'f.file_name'
        : 'f.created_at'
  const order = query.sortOrder === 'asc' ? 'ASC' : 'DESC'
  return `f.pinned DESC, ${field} ${order}, f.id ${order}`
}

export async function listFiles(db: D1Database, query: ImgbedListQuery, scope?: FileScope): Promise<ImgbedListResult> {
  const dir = normalizeDirectory(query.dir)
  const recursive = query.recursive === true
  const base = buildListWhere(query, dir, false, scope)
  const dirClause = dir ? `f.directory ${recursive ? "LIKE ? ESCAPE '\\'" : '= ?'}` : recursive ? '1 = 1' : "f.directory = ''"
  const dirBind = dir ? (recursive ? likePrefix(dir) : dir) : undefined
  const where = `${base.where} AND ${dirClause}`
  const binds = dirBind === undefined ? [...base.binds] : [...base.binds, dirBind]

  const totalRow = await db.prepare(`SELECT COUNT(*) AS n FROM imgbed_files f WHERE ${where}`)
    .bind(...binds).first<{ n: number }>()
  const directWhere = `${base.where} AND ${dir ? 'f.directory = ?' : "f.directory = ''"}`
  const directBinds = dir ? [...base.binds, dir] : [...base.binds]
  const directRow = recursive
    ? await db.prepare(`SELECT COUNT(*) AS n FROM imgbed_files f WHERE ${directWhere}`).bind(...directBinds).first<{ n: number }>()
    : totalRow

  const dirWhere = `${base.where} AND ${dir ? "f.directory LIKE ? ESCAPE '\\'" : '1 = 1'}`
  const dirBinds = dir ? [...base.binds, likePrefix(dir)] : [...base.binds]
  const dirRows = query.skipDirectories === true
    ? { results: [] as { directory: string }[] }
    : await db.prepare(
      `SELECT DISTINCT f.directory AS directory FROM imgbed_files f WHERE ${dirWhere}`,
    ).bind(...dirBinds).all<{ directory: string }>()
  const directorySet = new Set<string>()
  for (const row of dirRows.results ?? []) {
    if (!row.directory || !row.directory.startsWith(dir)) continue
    const relative = row.directory.slice(dir.length)
    const first = relative.split('/').filter(Boolean)[0]
    if (first) directorySet.add(`${dir}${first}/`)
  }

  const start = Math.max(0, Number(query.start) || 0)
  const count = query.count === -1 ? -1 : Math.min(Math.max(1, Number(query.count) || 50), 1000)
  const keyset = count !== -1 && query.afterId && Number.isFinite(query.afterCreatedAt)
    && (query.sort ?? 'time') === 'time' && query.sortOrder !== 'asc'
  const pageWhere = keyset
    ? `${where} AND (f.pinned < ? OR (f.pinned = ? AND (f.created_at < ? OR (f.created_at = ? AND f.id < ?))))`
    : where
  const pageBinds = keyset
    ? [...binds, query.afterPinned ? 1 : 0, query.afterPinned ? 1 : 0, query.afterCreatedAt, query.afterCreatedAt, query.afterId]
    : binds
  const limitSql = count === -1 ? '' : keyset ? ` LIMIT ${count}` : ` LIMIT ${count} OFFSET ${start}`
  const { results } = await db.prepare(
    `SELECT f.* FROM imgbed_files f WHERE ${pageWhere} ORDER BY ${sortSql(query)}${limitSql}`,
  ).bind(...pageBinds).all<FileRow>()

  const tags = new Map<string, string[]>()
  const ids = (results ?? []).map((row) => row.id)
  for (let offset = 0; offset < ids.length; offset += 50) {
    const chunk = ids.slice(offset, offset + 50)
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(',')
    const tagRows = await db.prepare(
      `SELECT file_id, tag FROM imgbed_file_tags WHERE file_id IN (${placeholders}) ORDER BY tag`,
    ).bind(...chunk).all<{ file_id: string; tag: string }>()
    for (const row of tagRows.results ?? []) {
      const list = tags.get(row.file_id) ?? []
      list.push(row.tag)
      tags.set(row.file_id, list)
    }
  }

  return {
    files: (results ?? []).map((row) => rowToFile(row, tags.get(row.id) ?? [])),
    directories: [...directorySet].sort((a, b) => a.localeCompare(b)),
    totalCount: Number(totalRow?.n ?? 0),
    directFileCount: Number(directRow?.n ?? 0),
    directFolderCount: directorySet.size,
    returnedCount: results?.length ?? 0,
  }
}

export async function listPublicTopTags(
  db: D1Database,
  allowedDirs: readonly string[],
  whiteListMode: boolean,
  limit = 100,
): Promise<{ tag: string; count: number }[]> {
  const entries = allowedDirs.map((entry) => entry.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean)
  if (!entries.length) return []
  const base = buildListWhere({
    accessStatus: ['normal'],
    galleryPublishedOnly: true,
    ...(whiteListMode ? { listType: ['White'] } : {}),
  }, '', false)
  const clauses: string[] = [base.where]
  const binds: unknown[] = [...base.binds]
  if (!entries.includes('*')) {
    const dirClauses: string[] = []
    for (const entry of entries) {
      binds.push(likePrefix(`${entry}/`))
      dirClauses.push(`f.directory LIKE ?${binds.length} ESCAPE '\\'`)
    }
    clauses.push(`(${dirClauses.join(' OR ')})`)
  }
  binds.push(limit)
  const { results } = await db.prepare(
    `SELECT t.tag AS tag, COUNT(*) AS n
       FROM imgbed_file_tags t
       JOIN imgbed_files f ON f.id = t.file_id AND f.deleted_at IS NULL
      WHERE ${clauses.join(' AND ')}
      GROUP BY t.tag
      ORDER BY n DESC, t.tag ASC
      LIMIT ?${binds.length}`,
  ).bind(...binds).all<{ tag: string; n: number }>()
  return (results ?? []).map((row) => ({ tag: row.tag, count: Number(row.n) }))
}
