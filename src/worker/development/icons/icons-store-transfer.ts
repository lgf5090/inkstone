/** Icon library import/export and thumbnail maintenance methods. */
import type { IconExport, IconImport } from '@shared/development/icons/types'
import { newId } from '../../lib/id'
import { nullableNumber, number, text } from './icons-store-support'
import type { Row } from './icons-store-support'
export async function listExports(db: D1Database, userId: string): Promise<IconExport[]> {
  const rows = await db.prepare(
    `SELECT * FROM development_icons_exports WHERE user_id=?1 ORDER BY created_at DESC LIMIT 20`,
  ).bind(userId).all<Row>()
  return (rows.results ?? []).map((row) => ({
    id: text(row.id),
    format: text(row.format, 'zip') as IconExport['format'],
    filename: text(row.filename),
    bytes: number(row.bytes),
    assetCount: number(row.asset_count),
    status: text(row.status, 'pending') as IconExport['status'],
    error: text(row.error),
    createdAt: number(row.created_at),
    expiresAt: number(row.expires_at),
    downloadUrl: `/api/development/icons/exports/${text(row.id)}/download`,
  }))
}

export async function createExportRow(db: D1Database, userId: string, input: { format: string; filename: string; r2Key: string; bytes: number; assetCount: number; expiresAt: number }): Promise<IconExport> {
  const id = newId()
  const now = Date.now()
  await db.prepare(
    `INSERT INTO development_icons_exports (user_id, id, format, filename, r2_key, bytes, asset_count, status, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'done', ?8, ?9)`,
  ).bind(userId, id, input.format, input.filename, input.r2Key, input.bytes, input.assetCount, now, input.expiresAt).run()
  return { id, format: input.format as IconExport['format'], filename: input.filename, bytes: input.bytes, assetCount: input.assetCount, status: 'done', error: '', createdAt: now, expiresAt: input.expiresAt, downloadUrl: `/api/development/icons/exports/${id}/download` }
}

export async function listImports(db: D1Database, userId: string): Promise<IconImport[]> {
  const rows = await db.prepare(`SELECT * FROM development_icons_imports WHERE user_id=?1 ORDER BY created_at DESC LIMIT 20`).bind(userId).all<Row>()
  return (rows.results ?? []).map((row) => ({
    id: text(row.id),
    kind: text(row.kind, 'upload') as IconImport['kind'],
    status: text(row.status, 'pending') as IconImport['status'],
    prefix: text(row.prefix),
    totalItems: number(row.total_items),
    processedItems: number(row.processed_items),
    failedItems: number(row.failed_items),
    skippedItems: number(row.skipped_items),
    bytesTotal: number(row.bytes_total),
    error: text(row.error),
    createdAt: number(row.created_at),
    updatedAt: number(row.updated_at),
    finishedAt: nullableNumber(row.finished_at),
  }))
}

/** The asset a repeated upload would duplicate, matched on its content hash. */
export async function findAssetBySha(db: D1Database, userId: string, format: string, sha256: string): Promise<string | null> {
  const row = await db.prepare(
    `SELECT id FROM development_icons_assets WHERE user_id = ?1 AND format = ?2 AND sha256 = ?3`,
  ).bind(userId, format, sha256).first<{ id: string }>()
  return row?.id ?? null
}

export interface NewAssetRow {
  id: string
  collectionId: string | null
  name: string
  format: string
  mime: string
  bytes: number
  width: number | null
  height: number | null
  viewBox?: string | null
  sha256: string
  r2Key: string
  thumbKey: string | null
  colorMode: string
  sanitized: number
  license?: string
  author?: string
  sourceUrl?: string
  createdAt: number
}

/** Records one uploaded asset after its bytes and thumbnails are already in R2. */
export async function insertAsset(db: D1Database, userId: string, asset: NewAssetRow): Promise<void> {
  await db.prepare(
    `INSERT INTO development_icons_assets
       (user_id, id, collection_id, name, name_key, format, mime, bytes, width, height, view_box, sha256, r2_key, thumb_key, keywords, color_mode, license, author, source_url, sanitized, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, '', ?15, ?16, ?17, ?18, ?19, ?20, ?20)`,
  ).bind(
    userId, asset.id, asset.collectionId, asset.name, asset.name.toLowerCase(), asset.format, asset.mime,
    asset.bytes, asset.width, asset.height, asset.viewBox ?? null, asset.sha256, asset.r2Key, asset.thumbKey, asset.colorMode,
    asset.license ?? '', asset.author ?? '', asset.sourceUrl ?? '', asset.sanitized, asset.createdAt,
  ).run()
}

export interface ExportDownloadRow {
  filename: string
  r2_key: string
  format: string
  expires_at: number
}

/** The export record behind a download link, before its expiration is judged. */
export async function findExportDownload(db: D1Database, userId: string, id: string): Promise<ExportDownloadRow | null> {
  const row = await db.prepare(
    `SELECT filename, r2_key, format, expires_at FROM development_icons_exports WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, id).first<ExportDownloadRow>()
  return row ?? null
}

export interface ThumbBackfillRow {
  userId: string
  id: string
  format: string
  mime: string
  sha256: string
  r2_key: string
}

/** Assets still missing a thumbnail, newest first, for the owner's background backfill. */
export async function listAssetsMissingThumb(db: D1Database, limit: number): Promise<ThumbBackfillRow[]> {
  const rows = await db.prepare(
    `SELECT user_id, id, format, mime, sha256, r2_key FROM development_icons_assets
      WHERE thumb_key IS NULL OR thumb_key='' ORDER BY created_at DESC LIMIT ?1`,
  ).bind(limit).all<ThumbBackfillRow>()
  return rows.results ?? []
}

export async function setAssetThumbKey(db: D1Database, userId: string, id: string, key: string): Promise<void> {
  await db.prepare(`UPDATE development_icons_assets SET thumb_key=?3 WHERE user_id=?1 AND id=?2`).bind(userId, id, key).run()
}
