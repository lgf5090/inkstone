/** Icon library storage row mapping, settings, and quota helpers. */
import type { IconAssetDetail, IconAssetSummary, IconBootstrap, IconCollection, IconLimits, IconSettings, IconTag, IconTagSummary, IconUsageSummary } from '@shared/development/icons/types'
import { ICON_DEFAULT_BATCH_LIMIT, ICON_DEFAULT_MAX_DIMENSION, ICON_DEFAULT_MAX_RASTER_BYTES, ICON_DEFAULT_MAX_SVG_BYTES, ICON_DEFAULT_QUOTA_BYTES, ICON_DEFAULT_ZIP_LIMIT_BYTES, ICON_DEFAULT_ZIP_LIMIT_ENTRIES, ICON_HARD_BATCH_LIMIT, ICON_HARD_MAX_DIMENSION, ICON_HARD_MAX_RASTER_BYTES, ICON_HARD_MAX_SVG_BYTES, ICON_HARD_QUOTA_BYTES, ICON_HARD_ZIP_LIMIT_BYTES, ICON_HARD_ZIP_LIMIT_ENTRIES, DEVELOPMENT_ICONS_SCHEMA_VERSIONS } from '@shared/development/icons/limits'
import { iconObjectUrl, iconPublicUrl, userShard } from './r2'
import { countsFor } from './icons-store-listing'
export type Row = Record<string, unknown>

export const ASSET_COLUMNS = `a.id, a.collection_id, a.name, a.name_key, a.format, a.mime, a.bytes,
  a.width, a.height, a.view_box, a.sha256, a.r2_key, a.thumb_key, a.keywords, a.color_mode,
  a.license, a.author, a.source_url, a.sanitized, a.created_at, a.updated_at`

export function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

export function number(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function collectionRow(row: Row): IconCollection {
  return {
    id: text(row.id),
    name: text(row.name),
    slug: text(row.slug),
    description: text(row.description),
    source: text(row.source, 'upload') as IconCollection['source'],
    license: text(row.license),
    homepage: text(row.homepage),
    sortOrder: number(row.sort_order),
    createdAt: number(row.created_at),
    updatedAt: number(row.updated_at),
    count: row.count === undefined ? undefined : number(row.count),
  }
}

export function tagRow(row: Row): IconTag {
  return {
    id: text(row.id),
    name: text(row.name),
    color: text(row.color, '#64748b'),
    parentId: typeof row.parent_id === 'string' ? row.parent_id : null,
    sortOrder: number(row.sort_order),
    createdAt: number(row.created_at),
    updatedAt: number(row.updated_at),
  }
}

export function tagSummary(row: Row): IconTagSummary {
  return { id: text(row.tag_id), name: text(row.name), color: text(row.color, '#64748b') }
}

export function assetSummary(row: Row, shard: string, tags: IconTagSummary[], favorited: boolean, pinned: boolean): IconAssetSummary {
  const format = text(row.format, 'svg') as IconAssetSummary['format']
  const sha256 = text(row.sha256)
  const rawUrl = iconObjectUrl(format, shard, sha256)
  const thumbKey = typeof row.thumb_key === 'string' ? row.thumb_key : ''
  const thumbUrl = thumbKey ? iconPublicUrl(thumbKey) : rawUrl
  const thumb2xKey = thumbKey.replace(/-w96\.webp$/, '-w192.webp')
  return {
    id: text(row.id),
    name: text(row.name),
    collectionId: typeof row.collection_id === 'string' ? row.collection_id : null,
    format,
    width: nullableNumber(row.width),
    height: nullableNumber(row.height),
    bytes: number(row.bytes),
    sha256,
    thumbUrl,
    thumb2xUrl: thumbKey ? iconPublicUrl(thumb2xKey) : thumbUrl,
    rawUrl,
    tags,
    favorited,
    pinned,
    colorMode: text(row.color_mode, 'unknown') as IconAssetSummary['colorMode'],
    updatedAt: number(row.updated_at),
  }
}

export function assetDetail(row: Row, shard: string, tags: IconTagSummary[], favorited: boolean, pinned: boolean, useCount: number, lastUsedAt: number | null): IconAssetDetail {
  return {
    ...assetSummary(row, shard, tags, favorited, pinned),
    mime: text(row.mime, 'application/octet-stream'),
    viewBox: typeof row.view_box === 'string' ? row.view_box : null,
    keywords: text(row.keywords),
    license: text(row.license),
    author: text(row.author),
    sourceUrl: text(row.source_url),
    sanitized: number(row.sanitized) === 1,
    createdAt: number(row.created_at),
    useCount,
    lastUsedAt,
  }
}

export async function ensureSettings(db: D1Database, userId: string, now = Date.now()): Promise<IconSettings> {
  await db.prepare(
    `INSERT OR IGNORE INTO development_icons_settings
      (user_id, quota_bytes, max_svg_bytes, max_raster_bytes, max_dimension, batch_limit, zip_limit_bytes, zip_limit_entries, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
  ).bind(
    userId,
    ICON_DEFAULT_QUOTA_BYTES,
    ICON_DEFAULT_MAX_SVG_BYTES,
    ICON_DEFAULT_MAX_RASTER_BYTES,
    ICON_DEFAULT_MAX_DIMENSION,
    ICON_DEFAULT_BATCH_LIMIT,
    ICON_DEFAULT_ZIP_LIMIT_BYTES,
    ICON_DEFAULT_ZIP_LIMIT_ENTRIES,
    now,
  ).run()
  const row = await db.prepare(`SELECT * FROM development_icons_settings WHERE user_id = ?1`).bind(userId).first<Row>()
  if (!row) throw new Error('The icon settings row could not be created')
  return {
    quotaBytes: number(row.quota_bytes, ICON_DEFAULT_QUOTA_BYTES),
    maxSvgBytes: number(row.max_svg_bytes, ICON_DEFAULT_MAX_SVG_BYTES),
    maxRasterBytes: number(row.max_raster_bytes, ICON_DEFAULT_MAX_RASTER_BYTES),
    maxDimension: number(row.max_dimension, ICON_DEFAULT_MAX_DIMENSION),
    batchLimit: number(row.batch_limit, ICON_DEFAULT_BATCH_LIMIT),
    zipLimitBytes: number(row.zip_limit_bytes, ICON_DEFAULT_ZIP_LIMIT_BYTES),
    zipLimitEntries: number(row.zip_limit_entries, ICON_DEFAULT_ZIP_LIMIT_ENTRIES),
  }
}

export async function ensureLimits(db: D1Database, now = Date.now()): Promise<IconLimits> {
  await db.prepare(
    `INSERT OR IGNORE INTO development_icons_limits
      (id, hard_quota_bytes, hard_max_svg_bytes, hard_max_raster_bytes, hard_max_dimension, hard_batch_limit, hard_zip_limit_bytes, hard_zip_limit_entries, updated_at)
     VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  ).bind(
    ICON_HARD_QUOTA_BYTES,
    ICON_HARD_MAX_SVG_BYTES,
    ICON_HARD_MAX_RASTER_BYTES,
    ICON_HARD_MAX_DIMENSION,
    ICON_HARD_BATCH_LIMIT,
    ICON_HARD_ZIP_LIMIT_BYTES,
    ICON_HARD_ZIP_LIMIT_ENTRIES,
    now,
  ).run()
  const row = await db.prepare(`SELECT * FROM development_icons_limits WHERE id = 1`).first<Row>()
  if (!row) throw new Error('The icon limits row could not be created')
  return {
    hardQuotaBytes: number(row.hard_quota_bytes, ICON_HARD_QUOTA_BYTES),
    hardMaxSvgBytes: number(row.hard_max_svg_bytes, ICON_HARD_MAX_SVG_BYTES),
    hardMaxRasterBytes: number(row.hard_max_raster_bytes, ICON_HARD_MAX_RASTER_BYTES),
    hardMaxDimension: number(row.hard_max_dimension, ICON_HARD_MAX_DIMENSION),
    hardBatchLimit: number(row.hard_batch_limit, ICON_HARD_BATCH_LIMIT),
    hardZipLimitBytes: number(row.hard_zip_limit_bytes, ICON_HARD_ZIP_LIMIT_BYTES),
    hardZipLimitEntries: number(row.hard_zip_limit_entries, ICON_HARD_ZIP_LIMIT_ENTRIES),
  }
}

export async function usageFor(db: D1Database, userId: string): Promise<IconUsageSummary> {
  const [settings, assets, outputs, exports] = await Promise.all([
    ensureSettings(db, userId),
    db.prepare(`SELECT COALESCE(SUM(bytes), 0) AS bytes FROM development_icons_assets WHERE user_id = ?1`).bind(userId).first<{ bytes: number }>(),
    db.prepare(`SELECT COALESCE(SUM(bytes), 0) AS bytes FROM development_icons_job_outputs WHERE user_id = ?1`).bind(userId).first<{ bytes: number }>(),
    db.prepare(`SELECT COALESCE(SUM(bytes), 0) AS bytes FROM development_icons_exports WHERE user_id = ?1 AND expires_at > ?2`).bind(userId, Date.now()).first<{ bytes: number }>(),
  ])
  const assetsBytes = number(assets?.bytes)
  const outputsBytes = number(outputs?.bytes)
  const exportsBytes = number(exports?.bytes)
  const usedBytes = assetsBytes + outputsBytes + exportsBytes
  return {
    usedBytes,
    quotaBytes: settings.quotaBytes,
    assetsBytes,
    outputsBytes,
    exportsBytes,
    overQuota: usedBytes > settings.quotaBytes,
  }
}

export interface IconDuplicateCandidate {
  id: string
  name: string
  format: string
  width: number | null
  height: number | null
  bytes: number
  sha256: string
  view_box: string | null
  r2_key: string
}

export async function listDuplicateCandidates(db: D1Database, userId: string, excludeId: string): Promise<IconDuplicateCandidate[]> {
  const { results } = await db.prepare(
    `SELECT id, name, format, width, height, bytes, sha256, view_box, r2_key
       FROM development_icons_assets
      WHERE user_id=?1 AND id<>?2
      ORDER BY created_at DESC LIMIT 200`,
  ).bind(userId, excludeId).all<IconDuplicateCandidate>()
  return results ?? []
}

export interface IconCollectionLicenseRow {
  id: string
  name: string
  license: string
  author: string
  source_url: string
  format: string
}

export async function getCollectionLicenseReport(
  db: D1Database,
  userId: string,
  collectionId: string,
): Promise<{ collection: { id: string; name: string; license: string }; assets: IconCollectionLicenseRow[] } | null> {
  const found = await db.prepare('SELECT id, name, license FROM development_icons_collections WHERE user_id = ?1 AND id = ?2')
    .bind(userId, collectionId)
    .first<{ id: string; name: string; license: string }>()
  if (!found) return null
  const { results } = await db.prepare(
    `SELECT id, name, license, author, source_url, format FROM development_icons_assets WHERE user_id = ?1 AND collection_id = ?2 AND deleted_at IS NULL ORDER BY name_key, id`,
  ).bind(userId, collectionId).all<IconCollectionLicenseRow>()
  return { collection: found, assets: results ?? [] }
}

export async function bootstrap(db: D1Database, userId: string, isOwner = false): Promise<IconBootstrap> {
  const [collectionsResult, tagsResult, settings, limits, shard, usage] = await Promise.all([
    db.prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM development_icons_assets a WHERE a.user_id = c.user_id AND a.collection_id = c.id AND a.deleted_at IS NULL) AS count
         FROM development_icons_collections c WHERE c.user_id = ?1 ORDER BY c.sort_order, c.name`,
    ).bind(userId).all<Row>(),
    db.prepare(`SELECT * FROM development_icons_tags WHERE user_id = ?1 ORDER BY sort_order, created_at`).bind(userId).all<Row>(),
    ensureSettings(db, userId),
    ensureLimits(db),
    userShard(userId),
    usageFor(db, userId),
  ])
  const counts = await countsFor(db, userId, shard)
  return {
    collections: (collectionsResult.results ?? []).map(collectionRow),
    tags: (tagsResult.results ?? []).map(tagRow),
    counts,
    settings,
    limits,
    usage,
    isOwner,
    schemaVersions: DEVELOPMENT_ICONS_SCHEMA_VERSIONS,
  }
}
