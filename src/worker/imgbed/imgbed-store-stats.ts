/** Image bed status summaries, random selection and usage statistics. */
import { parseSecuritySettings, type ImgbedOthersSettings, type ImgbedSecuritySettings } from '@shared/imgbed/settings'
import type { ImgbedFile, ImgbedListQuery, ImgbedPublicGalleryStatus, ImgbedShareStatus, ImgbedTagColor } from '@shared/imgbed/model'
import { publicDirectoryAllowed } from './access'
import { listTagColors } from './tags'
import { buildListWhere, likePrefix, normalizeDirectory } from './imgbed-store-query'
import { getSettingsGroup, rowToFile } from './imgbed-store-support'
import type { FileRow, FileScope } from './imgbed-store-support'
export const STATUS_QUERY_CHUNK_SIZE = 90

export interface ShareStatusRow {
  file_id: string
  active_count: number
  has_password: number
  expires_at: number | null
}

export interface AlbumCountRow {
  file_id: string
  album_count: number
}

export async function shareStatusesByFile(db: D1Database, ids: readonly string[], now: number): Promise<Map<string, ImgbedShareStatus>> {
  const statuses = new Map<string, ImgbedShareStatus>()
  for (let offset = 0; offset < ids.length; offset += STATUS_QUERY_CHUNK_SIZE) {
    const chunk = ids.slice(offset, offset + STATUS_QUERY_CHUNK_SIZE)
    const placeholders = chunk.map((_, index) => `?${index + 2}`).join(',')
    const { results } = await db.prepare(
      `SELECT file_id, COUNT(*) AS active_count,
              MAX(CASE WHEN password_hash <> '' THEN 1 ELSE 0 END) AS has_password,
              MIN(expires_at) AS expires_at
         FROM imgbed_share_tokens
        WHERE file_id IN (${placeholders}) AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > ?1)
        GROUP BY file_id`,
    ).bind(now, ...chunk).all<ShareStatusRow>()
    for (const row of results ?? []) {
      statuses.set(row.file_id, {
        activeCount: Number(row.active_count),
        hasPassword: row.has_password === 1,
        expiresAt: row.expires_at,
      })
    }
  }
  return statuses
}

export async function albumCountsByFile(db: D1Database, ids: readonly string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  for (let offset = 0; offset < ids.length; offset += STATUS_QUERY_CHUNK_SIZE) {
    const chunk = ids.slice(offset, offset + STATUS_QUERY_CHUNK_SIZE)
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(',')
    const { results } = await db.prepare(
      `SELECT file_id, COUNT(DISTINCT album_id) AS album_count
         FROM imgbed_album_files WHERE file_id IN (${placeholders}) GROUP BY file_id`,
    ).bind(...chunk).all<AlbumCountRow>()
    for (const row of results ?? []) counts.set(row.file_id, Number(row.album_count))
  }
  return counts
}

export function galleryStatus(
  file: ImgbedFile,
  others: ImgbedOthersSettings,
  security: ImgbedSecuritySettings,
): ImgbedPublicGalleryStatus {
  if (!others.publicBrowse.enabled) return { visible: false, reason: 'disabled' }
  if (!publicDirectoryAllowed(file.directory, others.publicBrowse.allowedDir)) {
    return { visible: false, reason: 'directory_not_allowed' }
  }
  if (file.listType === 'Block') return { visible: false, reason: 'blocked' }
  if (file.listType !== 'White' && file.label === 'adult') return { visible: false, reason: 'adult' }
  if (file.listType !== 'White' && security.access.whiteListMode) return { visible: false, reason: 'whitelist' }
  if (file.galleryPublished === false) return { visible: false, reason: 'not_published' }
  return { visible: true, reason: null }
}

export async function addLibraryStatuses(
  db: D1Database,
  files: readonly ImgbedFile[],
  options: { now?: number } = {},
): Promise<{ files: ImgbedFile[]; tagColors: Record<string, ImgbedTagColor> }> {
  if (!files.length) return { files: [], tagColors: {} }
  const [others, security] = await Promise.all([
    getSettingsGroup(db, 'others'),
    getSettingsGroup(db, 'security').then(parseSecuritySettings),
  ])
  const ids = files.map((file) => file.id)
  const [shares, albums, tagColors] = await Promise.all([
    shareStatusesByFile(db, ids, options.now ?? Date.now()),
    albumCountsByFile(db, ids),
    listTagColors(db, files.flatMap((file) => file.tags)),
  ])
  return {
    files: files.map((file) => ({
      ...file,
      publicGalleryStatus: galleryStatus(file, others, security),
      shareStatus: shares.get(file.id) ?? { activeCount: 0, hasPassword: false, expiresAt: null },
      albumCount: albums.get(file.id) ?? 0,
    })),
    tagColors,
  }
}

export async function randomFile(
  db: D1Database,
  query: ImgbedListQuery & { orientation?: 'landscape' | 'portrait' | 'square' },
): Promise<ImgbedFile | null> {
  const dir = normalizeDirectory(query.dir)
  const base = buildListWhere(query, dir, false)
  const clauses = [base.where]
  const binds = [...base.binds]
  if (dir) {
    clauses.push("f.directory LIKE ? ESCAPE '\\'")
    binds.push(likePrefix(dir))
  }
  if (query.orientation === 'landscape') clauses.push('f.width IS NOT NULL AND f.height IS NOT NULL AND f.width > f.height * 1.1')
  if (query.orientation === 'portrait') clauses.push('f.width IS NOT NULL AND f.height IS NOT NULL AND f.width < f.height * 0.9')
  if (query.orientation === 'square') clauses.push('f.width IS NOT NULL AND f.height IS NOT NULL AND f.width >= f.height * 0.9 AND f.width <= f.height * 1.1')
  const where = clauses.join(' AND ')
  const countRow = await db.prepare(`SELECT COUNT(*) AS n FROM imgbed_files f WHERE ${where}`).bind(...binds).first<{ n: number }>()
  const total = Number(countRow?.n ?? 0)
  if (!total) return null
  const offset = Math.floor(Math.random() * total)
  const row = await db.prepare(
    `SELECT f.* FROM imgbed_files f WHERE ${where} LIMIT 1 OFFSET ?${binds.length + 1}`,
  ).bind(...binds, offset).first<FileRow>()
  return row ? rowToFile(row) : null
}

export interface ImgbedPopularFile {
  id: string
  fileName: string
  sizeBytes: number
  viewCount: number
  bandwidthBytes: number
}

export interface ImgbedStats {
  totalFiles: number
  totalBytes: number
  totalViews: number
  totalBandwidthBytes: number
  popularFiles: ImgbedPopularFile[]
  topBandwidthFiles: ImgbedPopularFile[]
  categoryStats: Record<string, number>
  accessStats: { normal: number; blocked: number }
  labelStats: Record<string, number>
  directoryCount: number
  oldestAt: number | null
  newestAt: number | null
  lastUpdated: number | null
  uploadTrend: {
    labels: string[]
    total: number[]
    range: { startDate: string; endDate: string } | null
    groupBy: {
      category: { series: { name: string; total: number; data: number[] }[]; limited: boolean }
      directory: { series: { name: string; total: number; data: number[] }[]; limited: boolean }
    }
  }
}

export function localDay(ms: number, offsetMinutes: number): number {
  return Math.floor((ms - offsetMinutes * 60_000) / 86_400_000)
}

export function dayLabel(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10)
}

export function parseDay(value: string | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const ms = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : null
}

export async function getStats(
  db: D1Database,
  options: { timezoneOffset?: number; startDate?: string; endDate?: string; maxPoints?: number; seriesLimit?: number } = {},
  scope?: FileScope,
): Promise<ImgbedStats> {
  const ownerClause = scope?.userId === undefined ? '' : ' AND uploader_id = ?'
  const ownerBinds = scope?.userId === undefined ? [] : [scope.userId]
  const offset = Math.max(-14 * 60, Math.min(14 * 60, Math.trunc(options.timezoneOffset ?? 0)))
  const maxPoints = Math.max(7, Math.min(366, Math.trunc(options.maxPoints ?? 90)))
  const seriesLimit = Math.max(1, Math.min(20, Math.trunc(options.seriesLimit ?? 8)))
  const totals = await db.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(file_size_bytes), 0) AS bytes,
            COALESCE(SUM(view_count), 0) AS views, COALESCE(SUM(bandwidth_bytes), 0) AS bandwidth,
            MIN(created_at) AS oldest, MAX(created_at) AS newest, MAX(updated_at) AS updated,
            COUNT(DISTINCT directory) AS dirs
       FROM imgbed_files WHERE deleted_at IS NULL${ownerClause}`,
  ).bind(...ownerBinds).first<{ n: number; bytes: number; views: number; bandwidth: number; oldest: number | null; newest: number | null; updated: number | null; dirs: number }>()
  const category = await db.prepare(
    `SELECT category, COUNT(*) AS n FROM imgbed_files WHERE deleted_at IS NULL${ownerClause} GROUP BY category`,
  ).bind(...ownerBinds).all<{ category: string; n: number }>()
  const access = await db.prepare(
    `SELECT
       SUM(CASE WHEN list_type = 'Block' OR (label = 'adult' AND list_type <> 'White') THEN 0 ELSE 1 END) AS normal,
       SUM(CASE WHEN list_type = 'Block' OR (label = 'adult' AND list_type <> 'White') THEN 1 ELSE 0 END) AS blocked
       FROM imgbed_files WHERE deleted_at IS NULL${ownerClause}`,
  ).bind(...ownerBinds).first<{ normal: number; blocked: number }>()
  const labels = await db.prepare(
    `SELECT label, COUNT(*) AS n FROM imgbed_files WHERE deleted_at IS NULL${ownerClause} GROUP BY label`,
  ).bind(...ownerBinds).all<{ label: string; n: number }>()
  const popularSql = `SELECT id, file_name AS fileName, file_size_bytes AS sizeBytes,
                             view_count AS viewCount, bandwidth_bytes AS bandwidthBytes
                        FROM imgbed_files WHERE deleted_at IS NULL AND view_count > 0${ownerClause}
                        ORDER BY view_count DESC, id LIMIT 10`
  const bandwidthSql = `SELECT id, file_name AS fileName, file_size_bytes AS sizeBytes,
                               view_count AS viewCount, bandwidth_bytes AS bandwidthBytes
                          FROM imgbed_files WHERE deleted_at IS NULL AND bandwidth_bytes > 0${ownerClause}
                          ORDER BY bandwidth_bytes DESC, id LIMIT 10`
  const [popular, bandwidth] = await Promise.all([
    db.prepare(popularSql).all<ImgbedPopularFile>(),
    db.prepare(bandwidthSql).all<ImgbedPopularFile>(),
  ])
  const categoryStats: Record<string, number> = {}
  for (const row of category.results ?? []) {
    categoryStats[row.category] = (categoryStats[row.category] ?? 0) + row.n
  }
  const labelStats: Record<string, number> = {}
  for (const row of labels.results ?? []) labelStats[row.label || 'None'] = row.n

  const newest = totals?.newest ?? null
  const oldest = totals?.oldest ?? null
  const startDay = parseDay(options.startDate)
    ?? (newest === null ? null : localDay(newest, offset) - 6)
  const endDay = parseDay(options.endDate)
    ?? (newest === null ? null : localDay(newest, offset))
  let trend: ImgbedStats['uploadTrend'] = {
    labels: [], total: [], range: null,
    groupBy: { category: { series: [], limited: false }, directory: { series: [], limited: false } },
  }
  if (startDay !== null && endDay !== null) {
    const rangeStart = Math.min(startDay, endDay)
    const rangeEnd = Math.max(startDay, endDay)
    const span = rangeEnd - rangeStart + 1
    const bucket = Math.max(1, Math.ceil(span / maxPoints))
    const buckets = Math.ceil(span / bucket)
    const labels = Array.from({ length: buckets }, (_, index) => {
      const start = rangeStart + index * bucket
      const end = Math.min(rangeEnd, start + bucket - 1)
      return start === end ? dayLabel(start) : `${dayLabel(start)}~${dayLabel(end)}`
    })
    const rows = await db.prepare(
      `SELECT CAST((created_at - ?1) / 86400000 AS INTEGER) AS day, category, directory, COUNT(*) AS n
         FROM imgbed_files WHERE deleted_at IS NULL AND created_at >= ?2 AND created_at < ?3${scope?.userId === undefined ? '' : ' AND uploader_id = ?4'}
        GROUP BY day, category, directory`,
    ).bind(offset * 60_000, rangeStart * 86_400_000 + offset * 60_000, (rangeEnd + 1) * 86_400_000 + offset * 60_000, ...ownerBinds)
      .all<{ day: number; category: string; directory: string; n: number }>()
    const total = Array(buckets).fill(0) as number[]
    const groups = { category: new Map<string, number[]>(), directory: new Map<string, number[]>() }
    for (const row of rows.results ?? []) {
      const index = Math.floor((Number(row.day) - rangeStart) / bucket)
      if (index < 0 || index >= buckets) continue
      const count = Number(row.n)
      total[index] += count
      const categoryName = row.category
      for (const [map, name] of [[groups.category, categoryName], [groups.directory, row.directory || '/']] as const) {
        const data = map.get(name) ?? Array(buckets).fill(0)
        data[index] += count
        map.set(name, data)
      }
    }
    const series = (map: Map<string, number[]>) => {
      const entries = [...map.entries()].sort((left, right) => {
        const leftTotal = left[1].reduce((sum, value) => sum + value, 0)
        const rightTotal = right[1].reduce((sum, value) => sum + value, 0)
        return rightTotal - leftTotal || left[0].localeCompare(right[0])
      })
      const top = entries.slice(0, seriesLimit)
      const rest = entries.slice(seriesLimit)
      const out = top.map(([name, data]) => ({ name, total: data.reduce((sum, value) => sum + value, 0), data }))
      if (rest.length) {
        const data = Array(buckets).fill(0) as number[]
        for (const [, values] of rest) values.forEach((value, index) => { data[index] += value })
        out.push({ name: '__other__', total: data.reduce((sum, value) => sum + value, 0), data })
      }
      return { series: out, limited: rest.length > 0 }
    }
    trend = {
      labels,
      total,
      range: { startDate: dayLabel(rangeStart), endDate: dayLabel(rangeEnd) },
      groupBy: { category: series(groups.category), directory: series(groups.directory) },
    }
  }
  return {
    totalFiles: Number(totals?.n ?? 0),
    totalBytes: Number(totals?.bytes ?? 0),
    totalViews: Number(totals?.views ?? 0),
    totalBandwidthBytes: Number(totals?.bandwidth ?? 0),
    popularFiles: (popular.results ?? []).map((row) => ({ ...row, viewCount: Number(row.viewCount), bandwidthBytes: Number(row.bandwidthBytes) })),
    topBandwidthFiles: (bandwidth.results ?? []).map((row) => ({ ...row, viewCount: Number(row.viewCount), bandwidthBytes: Number(row.bandwidthBytes) })),
    categoryStats,
    accessStats: { normal: Number(access?.normal ?? 0), blocked: Number(access?.blocked ?? 0) },
    labelStats,
    directoryCount: Number(totals?.dirs ?? 0),
    oldestAt: oldest,
    newestAt: newest,
    lastUpdated: totals?.updated ?? null,
    uploadTrend: trend,
  }
}
