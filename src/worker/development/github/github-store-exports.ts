/** GitHub archive export records. */
import { MAX_EXPORTS_PER_USER, MAX_EXPORT_TOTAL_BYTES } from '@shared/development/github/limits'
import { EXPORT_COLUMNS, toExport } from './github-store-support'
import type { ExportInsert, ExportRecord, ExportRow } from './github-store-support'
export async function listExports(db: D1Database, userId: string): Promise<ExportRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT ${EXPORT_COLUMNS} FROM development_github_exports
        WHERE user_id = ?1
        ORDER BY created_at DESC`,
    )
    .bind(userId)
    .all<ExportRow>()
  return results.map(toExport)
}

export async function findExport(db: D1Database, userId: string, id: string): Promise<ExportRecord | null> {
  const row = await db
    .prepare(`SELECT ${EXPORT_COLUMNS} FROM development_github_exports WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, id)
    .first<ExportRow>()
  return row ? toExport(row) : null
}

export async function insertExport(
  db: D1Database,
  userId: string,
  record: ExportInsert,
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO development_github_exports (user_id, id, filename, format, r2_key, size, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
       WHERE (SELECT COUNT(*) FROM development_github_exports WHERE user_id = ?1) < ${MAX_EXPORTS_PER_USER}
         AND (SELECT COALESCE(SUM(size), 0) FROM development_github_exports WHERE user_id = ?1) + ?6 <= ${MAX_EXPORT_TOTAL_BYTES}`,
    )
    .bind(
      userId,
      record.id,
      record.filename,
      record.format,
      record.r2Key,
      record.size,
      record.createdAt,
    )
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function deleteExport(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM development_github_exports WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function listExpiredExports(
  db: D1Database,
  userId: string,
  cutoff: number,
): Promise<ExportRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT ${EXPORT_COLUMNS} FROM development_github_exports
        WHERE user_id = ?1 AND created_at < ?2`,
    )
    .bind(userId, cutoff)
    .all<ExportRow>()
  return results.map(toExport)
}
