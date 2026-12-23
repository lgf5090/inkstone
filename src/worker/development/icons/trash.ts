import type { D1Database } from '@cloudflare/workers-types'
import { ApiError } from '../../lib/errors'

export interface TrashAssetRow {
  id: string
  name: string
  format: string
  bytes: number
  width: number | null
  height: number | null
  deletedAt: number
}

export async function listDeletedAssets(db: D1Database, userId: string): Promise<TrashAssetRow[]> {
  const { results } = await db.prepare(
    `SELECT id, name, format, bytes, width, height, deleted_at
       FROM development_icons_assets
      WHERE user_id = ?1 AND deleted_at IS NOT NULL
      ORDER BY deleted_at DESC, id DESC LIMIT 500`,
  ).bind(userId).all<{ id: string; name: string; format: string; bytes: number; width: number | null; height: number | null; deleted_at: number }>()
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    format: row.format,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    deletedAt: row.deleted_at,
  }))
}

export async function restoreDeletedAsset(db: D1Database, userId: string, id: string): Promise<void> {
  const result = await db.prepare(
    `UPDATE development_icons_assets SET deleted_at = NULL, updated_at = ?3
      WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NOT NULL`,
  ).bind(userId, id, Date.now()).run()
  if (!result.meta.changes) throw ApiError.notFound('The deleted icon was not found')
}

export async function purgeDeletedAsset(db: D1Database, userId: string, id: string): Promise<{ r2Key: string; thumbKey: string | null } | null> {
  const row = await db.prepare(
    `SELECT r2_key, thumb_key FROM development_icons_assets WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NOT NULL`,
  ).bind(userId, id).first<{ r2_key: string; thumb_key: string | null }>()
  if (!row) return null
  const now = Date.now()
  await db.batch([
    db.prepare(`DELETE FROM development_icons_tag_links WHERE user_id = ?1 AND asset_id = ?2`).bind(userId, id),
    db.prepare(`DELETE FROM development_icons_user_state WHERE user_id = ?1 AND asset_id = ?2`).bind(userId, id),
    db.prepare(`DELETE FROM development_icons_usage_daily WHERE user_id = ?1 AND asset_id = ?2`).bind(userId, id),
    db.prepare(`DELETE FROM development_icons_asset_revisions WHERE user_id = ?1 AND asset_id = ?2`).bind(userId, id),
    db.prepare(
      `UPDATE development_icons_job_items SET status='skipped', error='icons_asset_deleted', updated_at=?3
        WHERE user_id = ?1 AND asset_id = ?2 AND status IN ('queued','running')`,
    ).bind(userId, id, now),
    db.prepare(`DELETE FROM development_icons_assets WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NOT NULL`).bind(userId, id),
  ])
  return { r2Key: row.r2_key, thumbKey: row.thumb_key }
}

export async function reviveDeletedAsset(db: D1Database, userId: string, format: string, sha256: string): Promise<string | null> {
  const row = await db.prepare(
    `SELECT id FROM development_icons_assets WHERE user_id = ?1 AND format = ?2 AND sha256 = ?3 AND deleted_at IS NOT NULL`,
  ).bind(userId, format, sha256).first<{ id: string }>()
  if (!row) return null
  await db.prepare(`UPDATE development_icons_assets SET deleted_at = NULL, updated_at = ?3 WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, row.id, Date.now()).run()
  return row.id
}

export async function purgeExpiredTrash(db: D1Database, userId: string, cutoff: number): Promise<{ r2Key: string; thumbKey: string | null }[]> {
  const { results } = await db.prepare(
    `SELECT id, r2_key, thumb_key FROM development_icons_assets
      WHERE user_id = ?1 AND deleted_at IS NOT NULL AND deleted_at < ?2 LIMIT 100`,
  ).bind(userId, cutoff).all<{ id: string; r2_key: string; thumb_key: string | null }>()
  const removed: { r2Key: string; thumbKey: string | null }[] = []
  for (const row of results) {
    const purged = await purgeDeletedAsset(db, userId, row.id)
    if (purged) removed.push(purged)
  }
  return removed
}