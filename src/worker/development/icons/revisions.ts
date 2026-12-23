import type { D1Database } from '@cloudflare/workers-types'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'

interface AssetRevisionRow {
  id: string
  asset_id: string
  sha256: string
  bytes: number
  r2_key: string
  thumb_key: string | null
  width: number | null
  height: number | null
  view_box: string | null
  note: string
  created_at: number
}

export interface IconRevisionSummary {
  id: string
  sha256: string
  bytes: number
  width: number | null
  height: number | null
  viewBox: string | null
  note: string
  createdAt: number
}

function toSummary(row: AssetRevisionRow): IconRevisionSummary {
  return {
    id: row.id,
    sha256: row.sha256,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    viewBox: row.view_box,
    note: row.note,
    createdAt: row.created_at,
  }
}

export async function snapshotAssetRevision(db: D1Database, userId: string, assetId: string, note: string): Promise<void> {
  const current = await db.prepare(
    `SELECT sha256, bytes, r2_key, thumb_key, width, height, view_box FROM development_icons_assets WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, assetId).first<{ sha256: string; bytes: number; r2_key: string; thumb_key: string | null; width: number | null; height: number | null; view_box: string | null }>()
  if (!current) return
  const now = Date.now()
  await db.batch([
    db.prepare(
      `INSERT INTO development_icons_asset_revisions (user_id, asset_id, id, sha256, bytes, r2_key, thumb_key, width, height, view_box, note, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
    ).bind(userId, assetId, newId(), current.sha256, current.bytes, current.r2_key, current.thumb_key, current.width, current.height, current.view_box, note.slice(0, 160), now),
    db.prepare(
      `DELETE FROM development_icons_asset_revisions
        WHERE user_id = ?1 AND asset_id = ?2 AND id NOT IN (
          SELECT id FROM development_icons_asset_revisions WHERE user_id = ?1 AND asset_id = ?2 ORDER BY created_at DESC, id DESC LIMIT 30
        )`,
    ).bind(userId, assetId),
  ])
}

export async function listAssetRevisions(db: D1Database, userId: string, assetId: string): Promise<IconRevisionSummary[]> {
  const asset = await db.prepare(`SELECT 1 AS n FROM development_icons_assets WHERE user_id = ?1 AND id = ?2`).bind(userId, assetId).first<{ n: number }>()
  if (!asset) throw ApiError.notFound('The icon was not found')
  const { results } = await db.prepare(
    `SELECT id, sha256, bytes, r2_key, thumb_key, width, height, view_box, note, created_at
       FROM development_icons_asset_revisions WHERE user_id = ?1 AND asset_id = ?2 ORDER BY created_at DESC, id DESC LIMIT 30`,
  ).bind(userId, assetId).all<Omit<AssetRevisionRow, 'asset_id'>>()
  return results.map((row) => toSummary({ ...row, asset_id: assetId }))
}

export async function restoreAssetRevision(db: D1Database, userId: string, assetId: string, revisionId: string): Promise<{ r2Key: string; thumbKey: string | null }> {
  const revision = await db.prepare(
    `SELECT id, asset_id, sha256, bytes, r2_key, thumb_key, width, height, view_box, note, created_at
       FROM development_icons_asset_revisions WHERE user_id = ?1 AND asset_id = ?2 AND id = ?3`,
  ).bind(userId, assetId, revisionId).first<AssetRevisionRow>()
  if (!revision) throw ApiError.notFound('The icon revision was not found')
  const current = await db.prepare(
    `SELECT sha256, r2_key, thumb_key FROM development_icons_assets WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, assetId).first<{ sha256: string; r2_key: string; thumb_key: string | null }>()
  if (!current) throw ApiError.notFound('The icon object was not found')
  if (current.sha256 === revision.sha256) throw ApiError.badRequest('That revision is already current')
  await snapshotAssetRevision(db, userId, assetId, 'before-restore')
  const now = Date.now()
  await db.prepare(
    `UPDATE development_icons_assets
        SET sha256 = ?3, bytes = ?4, r2_key = ?5, thumb_key = ?6, width = ?7, height = ?8, view_box = ?9, updated_at = ?10
      WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, assetId, revision.sha256, revision.bytes, revision.r2_key, revision.thumb_key, revision.width, revision.height, revision.view_box, now).run()
  return { r2Key: current.r2_key, thumbKey: current.thumb_key }
}