/** Icon library collection, tag, asset write, and statistics methods. */
import type { IconCollection, IconLimits, IconSettings, IconTag } from '@shared/development/icons/types'
import {
  ICON_HARD_BATCH_LIMIT,
  ICON_HARD_MAX_DIMENSION,
  ICON_HARD_MAX_RASTER_BYTES,
  ICON_HARD_MAX_SVG_BYTES,
  ICON_HARD_QUOTA_BYTES,
  ICON_HARD_ZIP_LIMIT_BYTES,
  ICON_HARD_ZIP_LIMIT_ENTRIES,
} from '@shared/development/icons/limits'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { ensureLimits, ensureSettings, text } from './icons-store-support'
import type { Row } from './icons-store-support'

export async function assertCollectionOwned(db: D1Database, userId: string, collectionId: string): Promise<void> {
  const row = await db.prepare(
    `SELECT 1 AS n FROM development_icons_collections WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, collectionId).first()
  if (!row) throw ApiError.badRequest('The collection was not found')
}

async function assertAssetOwned(db: D1Database, userId: string, id: string): Promise<void> {
  const row = await db.prepare(
    `SELECT 1 AS n FROM development_icons_assets WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, id).first()
  if (!row) throw ApiError.notFound('The icon was not found')
}

async function assertTagsOwned(db: D1Database, userId: string, tagIds: readonly string[]): Promise<void> {
  const unique = [...new Set(tagIds)]
  if (!unique.length) return
  let found = 0
  for (let index = 0; index < unique.length; index += 80) {
    const slice = unique.slice(index, index + 80)
    const marks = slice.map((_, offset) => `?${offset + 2}`).join(', ')
    const row = await db.prepare(
      `SELECT COUNT(*) AS n FROM development_icons_tags WHERE user_id = ?1 AND id IN (${marks})`,
    ).bind(userId, ...slice).first<{ n: number }>()
    found += Number(row?.n ?? 0)
  }
  if (found !== unique.length) throw ApiError.badRequest('A tag was not found')
}

export async function createCollection(db: D1Database, userId: string, input: { name: string; description: string; source: string; license: string; homepage: string; sortOrder: number }): Promise<IconCollection> {
  const id = newId()
  const now = Date.now()
  const slug = input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || id
  await db.prepare(
    `INSERT INTO development_icons_collections (user_id, id, name, slug, description, source, license, homepage, sort_order, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)`,
  ).bind(userId, id, input.name, slug, input.description, input.source, input.license, input.homepage, input.sortOrder, now).run()
  return { id, name: input.name, slug, description: input.description, source: input.source as IconCollection['source'], license: input.license, homepage: input.homepage, sortOrder: input.sortOrder, createdAt: now, updatedAt: now }
}

export async function updateCollection(db: D1Database, userId: string, id: string, patch: Record<string, unknown>): Promise<void> {
  const fields: string[] = []
  const values: unknown[] = [userId, id]
  const set = (column: string, value: unknown): void => {
    values.push(value)
    fields.push(`${column} = ?${values.length}`)
  }
  if (patch.name !== undefined) set('name', patch.name)
  if (patch.description !== undefined) set('description', patch.description)
  if (patch.license !== undefined) set('license', patch.license)
  if (patch.homepage !== undefined) set('homepage', patch.homepage)
  if (patch.sortOrder !== undefined) set('sort_order', patch.sortOrder)
  if (!fields.length) return
  values.push(Date.now())
  fields.push(`updated_at = ?${values.length}`)
  const result = await db.prepare(`UPDATE development_icons_collections SET ${fields.join(', ')} WHERE user_id = ?1 AND id = ?2`).bind(...values).run()
  if (!result.meta.changes) throw ApiError.notFound('The collection was not found')
}

export async function deleteCollection(db: D1Database, userId: string, id: string): Promise<void> {
  const exists = await db.prepare(`SELECT 1 AS n FROM development_icons_collections WHERE user_id = ?1 AND id = ?2`).bind(userId, id).first()
  if (!exists) throw ApiError.notFound('The collection was not found')
  const now = Date.now()
  await db.batch([
    db.prepare(`UPDATE development_icons_assets SET collection_id = NULL, updated_at = ?3 WHERE user_id = ?1 AND collection_id = ?2`).bind(userId, id, now),
    db.prepare(`DELETE FROM development_icons_collections WHERE user_id = ?1 AND id = ?2`).bind(userId, id),
  ])
}

export async function createTag(db: D1Database, userId: string, input: { name: string; color: string; parentId: string | null; sortOrder: number }): Promise<IconTag> {
  if (input.parentId) {
    const parent = await db.prepare(`SELECT id FROM development_icons_tags WHERE user_id = ?1 AND id = ?2`).bind(userId, input.parentId).first()
    if (!parent) throw ApiError.badRequest('The parent tag was not found')
  }
  const duplicate = await db.prepare(
    `SELECT id FROM development_icons_tags WHERE user_id = ?1 AND name_key = ?2 AND parent_id IS ?3`,
  ).bind(userId, input.name.trim().toLowerCase(), input.parentId).first()
  if (duplicate) throw ApiError.conflict('A tag with this name already exists here')
  const id = newId()
  const now = Date.now()
  await db.prepare(
    `INSERT INTO development_icons_tags (user_id, id, name, name_key, color, parent_id, sort_order, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`,
  ).bind(userId, id, input.name, input.name.toLowerCase(), input.color, input.parentId, input.sortOrder, now).run()
  return { id, name: input.name, color: input.color, parentId: input.parentId, sortOrder: input.sortOrder, createdAt: now, updatedAt: now }
}

export async function updateTag(db: D1Database, userId: string, id: string, patch: Record<string, unknown>): Promise<void> {
  if (patch.parentId) {
    const rows = await db.prepare(`SELECT id, parent_id FROM development_icons_tags WHERE user_id = ?1`).bind(userId).all<Row>()
    const known = new Set((rows.results ?? []).map((row) => text(row.id)))
    if (!known.has(String(patch.parentId))) throw ApiError.badRequest('The parent tag was not found')
    const descendants = new Set<string>([id])
    let changed = true
    while (changed) {
      changed = false
      for (const row of rows.results ?? []) {
        const rowId = text(row.id)
        const parentId = typeof row.parent_id === 'string' ? row.parent_id : null
        if (parentId && descendants.has(parentId) && !descendants.has(rowId)) {
          descendants.add(rowId)
          changed = true
        }
      }
    }
    if (descendants.has(String(patch.parentId))) throw ApiError.badRequest('A tag cannot be moved under its own descendant')
  }
  const fields: string[] = []
  const values: unknown[] = [userId, id]
  const set = (column: string, value: unknown): void => {
    values.push(value)
    fields.push(`${column} = ?${values.length}`)
  }
  const existing = await db.prepare(
    `SELECT name_key, parent_id FROM development_icons_tags WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, id).first<Row>()
  if (!existing) throw ApiError.notFound('The tag was not found')
  if (patch.name !== undefined || patch.parentId !== undefined) {
    const nextKey = patch.name !== undefined ? String(patch.name).trim().toLowerCase() : text(existing.name_key)
    const nextParent = patch.parentId !== undefined
      ? (typeof patch.parentId === 'string' ? patch.parentId : null)
      : (typeof existing.parent_id === 'string' ? existing.parent_id : null)
    const duplicate = await db.prepare(
      `SELECT id FROM development_icons_tags WHERE user_id = ?1 AND name_key = ?2 AND parent_id IS ?3 AND id != ?4`,
    ).bind(userId, nextKey, nextParent, id).first()
    if (duplicate) throw ApiError.conflict('A tag with this name already exists here')
  }
  if (patch.name !== undefined) {
    set('name', patch.name)
    set('name_key', String(patch.name).trim().toLowerCase())
  }
  if (patch.color !== undefined) set('color', patch.color)
  if (patch.parentId !== undefined) set('parent_id', patch.parentId)
  if (patch.sortOrder !== undefined) set('sort_order', patch.sortOrder)
  if (!fields.length) return
  values.push(Date.now())
  fields.push(`updated_at = ?${values.length}`)
  const result = await db.prepare(`UPDATE development_icons_tags SET ${fields.join(', ')} WHERE user_id = ?1 AND id = ?2`).bind(...values).run()
  if (!result.meta.changes) throw ApiError.notFound('The tag was not found')
}

export async function deleteTag(db: D1Database, userId: string, id: string): Promise<void> {
  const rows = await db.prepare(`SELECT id, parent_id FROM development_icons_tags WHERE user_id = ?1`).bind(userId).all<Row>()
  const all = rows.results ?? []
  if (!all.some((row) => text(row.id) === id)) throw ApiError.notFound('The tag was not found')
  const remove = new Set<string>([id])
  let changed = true
  while (changed) {
    changed = false
    for (const row of all) {
      const rowId = text(row.id)
      const parentId = typeof row.parent_id === 'string' ? row.parent_id : null
      if (parentId && remove.has(parentId) && !remove.has(rowId)) {
        remove.add(rowId)
        changed = true
      }
    }
  }
  const ids = [...remove]
  const placeholders = ids.map((_, index) => `?${index + 2}`).join(', ')
  await db.batch([
    db.prepare(`DELETE FROM development_icons_tag_links WHERE user_id = ?1 AND tag_id IN (${placeholders})`).bind(userId, ...ids),
    db.prepare(`DELETE FROM development_icons_tags WHERE user_id = ?1 AND id IN (${placeholders})`).bind(userId, ...ids),
  ])
}

export async function setAsset(db: D1Database, userId: string, id: string, patch: Record<string, unknown>): Promise<void> {
  const fields: string[] = []
  const values: unknown[] = [userId, id]
  const set = (column: string, value: unknown): void => {
    values.push(value)
    fields.push(`${column} = ?${values.length}`)
  }
  if (patch.name !== undefined) {
    set('name', patch.name)
    set('name_key', String(patch.name).toLowerCase())
  }
  if (patch.collectionId !== undefined) set('collection_id', patch.collectionId)
  if (patch.keywords !== undefined) set('keywords', patch.keywords)
  if (patch.license !== undefined) set('license', patch.license)
  if (patch.sourceUrl !== undefined) set('source_url', patch.sourceUrl)
  const hasTags = Array.isArray(patch.tagIds)
  if (!fields.length && !hasTags) return
  await assertAssetOwned(db, userId, id)
  if (typeof patch.collectionId === 'string') await assertCollectionOwned(db, userId, patch.collectionId)
  if (fields.length) {
    values.push(Date.now())
    fields.push(`updated_at = ?${values.length}`)
    const result = await db.prepare(`UPDATE development_icons_assets SET ${fields.join(', ')} WHERE user_id = ?1 AND id = ?2`).bind(...values).run()
    if (!result.meta.changes) throw ApiError.notFound('The icon was not found')
  }
  if (hasTags) await setAssetTags(db, userId, id, (patch.tagIds as unknown[]).map(String))
}

export async function setAssetTags(db: D1Database, userId: string, id: string, tagIds: string[]): Promise<void> {
  const unique = [...new Set(tagIds)]
  await assertAssetOwned(db, userId, id)
  if (unique.length) await assertTagsOwned(db, userId, unique)
  const statements = [
    db.prepare(`DELETE FROM development_icons_tag_links WHERE user_id = ?1 AND asset_id = ?2`).bind(userId, id),
    ...unique.map((tagId) => db.prepare(
      `INSERT OR IGNORE INTO development_icons_tag_links (user_id, asset_id, tag_id, created_at) VALUES (?1, ?2, ?3, ?4)`,
    ).bind(userId, id, tagId, Date.now())),
    db.prepare(`UPDATE development_icons_assets SET updated_at = ?3 WHERE user_id = ?1 AND id = ?2`).bind(userId, id, Date.now()),
  ]
  await db.batch(statements)
}

export async function deleteAsset(db: D1Database, userId: string, id: string): Promise<{ r2Key: string; thumbKey: string | null }> {
  const row = await db.prepare(`SELECT r2_key, thumb_key FROM development_icons_assets WHERE user_id = ?1 AND id = ?2`).bind(userId, id).first<Row>()
  if (!row) throw ApiError.notFound('The icon was not found')
  const now = Date.now()
  await db.batch([
    db.prepare(`DELETE FROM development_icons_tag_links WHERE user_id = ?1 AND asset_id = ?2`).bind(userId, id),
    db.prepare(`DELETE FROM development_icons_user_state WHERE user_id = ?1 AND asset_id = ?2`).bind(userId, id),
    db.prepare(`DELETE FROM development_icons_usage_daily WHERE user_id = ?1 AND asset_id = ?2`).bind(userId, id),
    db.prepare(
      `UPDATE development_icons_job_items SET status='skipped', error='icons_asset_deleted', updated_at=?3
        WHERE user_id = ?1 AND asset_id = ?2 AND status IN ('queued','running')`,
    ).bind(userId, id, now),
    db.prepare(`DELETE FROM development_icons_assets WHERE user_id = ?1 AND id = ?2`).bind(userId, id),
  ])
  return { r2Key: text(row.r2_key), thumbKey: typeof row.thumb_key === 'string' ? row.thumb_key : null }
}

export async function replaceAssetSvg(db: D1Database, userId: string, id: string, input: { sha256: string; bytes: number; r2Key: string; thumbKey: string | null; width: number; height: number; viewBox: string }): Promise<{ r2Key: string; thumbKey: string | null }> {
  const current = await db.prepare(
    `SELECT r2_key, thumb_key FROM development_icons_assets WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, id).first<Row>()
  if (!current) throw ApiError.notFound('The icon was not found')
  const result = await db.prepare(
    `UPDATE development_icons_assets
        SET sha256 = ?3, bytes = ?4, r2_key = ?5, thumb_key = ?6, width = ?7, height = ?8, view_box = ?9,
            updated_at = ?10
      WHERE user_id = ?1 AND id = ?2`,
  ).bind(
    userId, id, input.sha256, input.bytes, input.r2Key, input.thumbKey, input.width, input.height, input.viewBox, Date.now(),
  ).run()
  if (!result.meta.changes) throw ApiError.notFound('The icon was not found')
  return { r2Key: text(current.r2_key), thumbKey: typeof current.thumb_key === 'string' ? current.thumb_key : null }
}

export async function setState(db: D1Database, userId: string, id: string, patch: { favorited?: boolean; pinned?: boolean }): Promise<void> {
  await assertAssetOwned(db, userId, id)
  const now = Date.now()
  const favorite = patch.favorited === undefined ? null : patch.favorited ? 1 : 0
  const pinned = patch.pinned === undefined ? null : patch.pinned ? 1 : 0
  await db.prepare(
    `INSERT INTO development_icons_user_state (user_id, asset_id, favorited, pinned, pinned_at, use_count, last_used_at, updated_at)
     VALUES (?1, ?2, COALESCE(?3, 0), COALESCE(?4, 0), CASE WHEN ?4 = 1 THEN ?5 ELSE NULL END, 0, NULL, ?5)
     ON CONFLICT(user_id, asset_id) DO UPDATE SET
       favorited = COALESCE(?3, favorited),
       pinned = COALESCE(?4, pinned),
       pinned_at = CASE WHEN ?4 = 1 THEN ?5 WHEN ?4 = 0 THEN NULL ELSE pinned_at END,
       updated_at = ?5`,
  ).bind(userId, id, favorite, pinned, now).run()
}

export async function recordUsage(db: D1Database, userId: string, id: string, action: string, day: string): Promise<void> {
  await assertAssetOwned(db, userId, id)
  const now = Date.now()
  await db.batch([
    db.prepare(
      `INSERT INTO development_icons_usage_daily (user_id, day, asset_id, action, count, updated_at)
       VALUES (?1, ?2, ?3, ?4, 1, ?5)
       ON CONFLICT(user_id, day, asset_id, action) DO UPDATE SET count = count + 1, updated_at = ?5`,
    ).bind(userId, day, id, action, now),
    db.prepare(
      `INSERT INTO development_icons_user_state (user_id, asset_id, favorited, pinned, pinned_at, use_count, last_used_at, updated_at)
       VALUES (?1, ?2, 0, 0, NULL, 1, ?3, ?3)
       ON CONFLICT(user_id, asset_id) DO UPDATE SET use_count = use_count + 1, last_used_at = ?3, updated_at = ?3`,
    ).bind(userId, id, now),
  ])
}

export async function stats(db: D1Database, userId: string, days = 365): Promise<{ daily: { day: string; count: number }[]; top: { id: string; name: string; count: number }[] }> {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  const [daily, top] = await Promise.all([
    db.prepare(
      `SELECT day, SUM(count) AS count FROM development_icons_usage_daily
        WHERE user_id = ?1 AND day >= ?2 GROUP BY day ORDER BY day`,
    ).bind(userId, cutoff).all<{ day: string; count: number }>(),
    db.prepare(
      `SELECT u.asset_id AS id, a.name, SUM(u.count) AS count
         FROM development_icons_usage_daily u
         JOIN development_icons_assets a ON a.user_id = u.user_id AND a.id = u.asset_id
        WHERE u.user_id = ?1 AND u.day >= ?2
        GROUP BY u.asset_id ORDER BY count DESC LIMIT 12`,
    ).bind(userId, cutoff).all<{ id: string; name: string; count: number }>(),
  ])
  return { daily: daily.results ?? [], top: top.results ?? [] }
}

export async function updateSettings(db: D1Database, userId: string, patch: Record<string, number>): Promise<IconSettings> {
  const settings = await ensureSettings(db, userId)
  const limits = await ensureLimits(db)
  const merged = {
    quotaBytes: Math.max(1, Math.min(patch.quotaBytes ?? settings.quotaBytes, limits.hardQuotaBytes)),
    maxSvgBytes: Math.max(1, Math.min(patch.maxSvgBytes ?? settings.maxSvgBytes, limits.hardMaxSvgBytes)),
    maxRasterBytes: Math.max(1, Math.min(patch.maxRasterBytes ?? settings.maxRasterBytes, limits.hardMaxRasterBytes)),
    maxDimension: Math.max(1, Math.min(patch.maxDimension ?? settings.maxDimension, limits.hardMaxDimension)),
    batchLimit: Math.max(1, Math.min(patch.batchLimit ?? settings.batchLimit, limits.hardBatchLimit)),
    zipLimitBytes: Math.max(1, Math.min(patch.zipLimitBytes ?? settings.zipLimitBytes, limits.hardZipLimitBytes)),
    zipLimitEntries: Math.max(1, Math.min(patch.zipLimitEntries ?? settings.zipLimitEntries, limits.hardZipLimitEntries)),
  }
  await db.prepare(
    `UPDATE development_icons_settings SET quota_bytes=?2, max_svg_bytes=?3, max_raster_bytes=?4, max_dimension=?5,
       batch_limit=?6, zip_limit_bytes=?7, zip_limit_entries=?8, updated_at=?9 WHERE user_id=?1`,
  ).bind(userId, merged.quotaBytes, merged.maxSvgBytes, merged.maxRasterBytes, merged.maxDimension, merged.batchLimit, merged.zipLimitBytes, merged.zipLimitEntries, Date.now()).run()
  return merged
}

export async function updateLimits(db: D1Database, patch: Record<string, number>): Promise<IconLimits> {
  const limits = await ensureLimits(db)
  const limit = (value: number, max: number): number => Math.max(1, Math.min(max, Math.floor(value)))
  const merged = {
    hardQuotaBytes: limit(patch.hardQuotaBytes ?? limits.hardQuotaBytes, ICON_HARD_QUOTA_BYTES),
    hardMaxSvgBytes: limit(patch.hardMaxSvgBytes ?? limits.hardMaxSvgBytes, ICON_HARD_MAX_SVG_BYTES),
    hardMaxRasterBytes: limit(patch.hardMaxRasterBytes ?? limits.hardMaxRasterBytes, ICON_HARD_MAX_RASTER_BYTES),
    hardMaxDimension: limit(patch.hardMaxDimension ?? limits.hardMaxDimension, ICON_HARD_MAX_DIMENSION),
    hardBatchLimit: limit(patch.hardBatchLimit ?? limits.hardBatchLimit, ICON_HARD_BATCH_LIMIT),
    hardZipLimitBytes: limit(patch.hardZipLimitBytes ?? limits.hardZipLimitBytes, ICON_HARD_ZIP_LIMIT_BYTES),
    hardZipLimitEntries: limit(patch.hardZipLimitEntries ?? limits.hardZipLimitEntries, ICON_HARD_ZIP_LIMIT_ENTRIES),
  }
  await db.prepare(
    `UPDATE development_icons_limits SET hard_quota_bytes=?1, hard_max_svg_bytes=?2, hard_max_raster_bytes=?3,
       hard_max_dimension=?4, hard_batch_limit=?5, hard_zip_limit_bytes=?6, hard_zip_limit_entries=?7, updated_at=?8 WHERE id=1`,
  ).bind(merged.hardQuotaBytes, merged.hardMaxSvgBytes, merged.hardMaxRasterBytes, merged.hardMaxDimension, merged.hardBatchLimit, merged.hardZipLimitBytes, merged.hardZipLimitEntries, Date.now()).run()
  return merged
}