import {
  HISTORY_LIMIT_DEFAULT,
  HISTORY_LIMIT_MAX,
  HISTORY_LIMIT_MIN,
} from '@shared/development/database/types'
import type { DatabaseSettings, QueryHistoryEntry, SavedQuery } from '@shared/development/database/types'
import type { SavedQueryInsert, SavedQueryPatch, HistoryInsert, ExportRecord, ExportInsert, SavedQueryRow, HistoryRow, ExportRow } from './store-connections'
import { SAVED_QUERY_COLUMNS, HISTORY_COLUMNS, EXPORT_COLUMNS, rowToSavedQuery, rowToHistory, rowToExport } from './store-connections'
export * from './store-connections'
export * from './store-preferences'

export async function listSavedQueries(
  db: D1Database,
  userId: string,
  connectionId?: string,
): Promise<SavedQuery[]> {
  const result = connectionId
    ? await db
        .prepare(
          `SELECT ${SAVED_QUERY_COLUMNS}
             FROM development_database_saved_queries
            WHERE user_id = ?1 AND connection_id = ?2
            ORDER BY updated_at DESC, id DESC`,
        )
        .bind(userId, connectionId)
        .all<SavedQueryRow>()
    : await db
        .prepare(
          `SELECT ${SAVED_QUERY_COLUMNS}
             FROM development_database_saved_queries
            WHERE user_id = ?1
            ORDER BY updated_at DESC, id DESC`,
        )
        .bind(userId)
        .all<SavedQueryRow>()
  return (result.results ?? []).map(rowToSavedQuery)
}

export async function countSavedQueries(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM development_database_saved_queries WHERE user_id = ?1')
    .bind(userId)
    .first<{ count: number }>()
  return row?.count ?? 0
}

export async function findSavedQuery(
  db: D1Database,
  userId: string,
  id: string,
): Promise<SavedQuery | null> {
  const row = await db
    .prepare(
      `SELECT ${SAVED_QUERY_COLUMNS}
         FROM development_database_saved_queries
        WHERE user_id = ?1 AND id = ?2`,
    )
    .bind(userId, id)
    .first<SavedQueryRow>()
  return row ? rowToSavedQuery(row) : null
}

export async function insertSavedQuery(
  db: D1Database,
  userId: string,
  record: SavedQueryInsert,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO development_database_saved_queries
         (user_id, id, connection_id, name, sql, namespace, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    )
    .bind(
      userId,
      record.id,
      record.connectionId,
      record.name,
      record.sql,
      record.namespace,
      record.createdAt,
      record.updatedAt,
    )
    .run()
}

export async function updateSavedQuery(
  db: D1Database,
  userId: string,
  id: string,
  patch: SavedQueryPatch,
  updatedAt: number,
): Promise<SavedQuery | null> {
  const sets: string[] = []
  const values: unknown[] = []
  if (patch.name !== undefined) {
    values.push(patch.name)
    sets.push(`name = ?${values.length}`)
  }
  if (patch.sql !== undefined) {
    values.push(patch.sql)
    sets.push(`sql = ?${values.length}`)
  }
  if (patch.namespace !== undefined) {
    values.push(patch.namespace || 'default')
    sets.push(`namespace = ?${values.length}`)
  }
  if (sets.length > 0) {
    values.push(updatedAt)
    sets.push(`updated_at = ?${values.length}`)
    values.push(userId, id)
    await db
      .prepare(
        `UPDATE development_database_saved_queries
            SET ${sets.join(', ')}
          WHERE user_id = ?${values.length - 1} AND id = ?${values.length}`,
      )
      .bind(...values)
      .run()
  }
  return await findSavedQuery(db, userId, id)
}

export async function deleteSavedQuery(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM development_database_saved_queries WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function insertHistory(
  db: D1Database,
  userId: string,
  entry: HistoryInsert,
  createdAt: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO development_database_query_history
         (user_id, id, connection_id, query, executed_at, duration_ms, rows, bytes, error, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
    )
    .bind(
      userId,
      entry.id,
      entry.connectionId,
      entry.query,
      entry.executedAt,
      entry.durationMs,
      entry.rows ?? null,
      entry.bytes ?? null,
      entry.error,
      createdAt,
    )
    .run()
}

export async function trimHistory(
  db: D1Database,
  userId: string,
  connectionId: string,
  limit: number,
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM development_database_query_history
        WHERE user_id = ?1 AND connection_id = ?2 AND id NOT IN (
          SELECT id FROM development_database_query_history
           WHERE user_id = ?3 AND connection_id = ?4
           ORDER BY executed_at DESC, id DESC
           LIMIT ?5
        )`,
    )
    .bind(userId, connectionId, userId, connectionId, limit)
    .run()
}

export async function recordHistory(
  db: D1Database,
  userId: string,
  entry: HistoryInsert,
  limit: number,
  createdAt: number,
): Promise<void> {
  await insertHistory(db, userId, entry, createdAt)
  await trimHistory(db, userId, entry.connectionId, limit)
}

export async function listHistory(
  db: D1Database,
  userId: string,
  connectionId: string,
  limit: number,
): Promise<QueryHistoryEntry[]> {
  const result = await db
    .prepare(
      `SELECT ${HISTORY_COLUMNS}
         FROM development_database_query_history
        WHERE user_id = ?1 AND connection_id = ?2
        ORDER BY executed_at DESC, id DESC
        LIMIT ?3`,
    )
    .bind(userId, connectionId, limit)
    .all<HistoryRow>()
  return (result.results ?? []).map(rowToHistory)
}

export async function clearHistory(
  db: D1Database,
  userId: string,
  connectionId: string,
): Promise<void> {
  await db
    .prepare('DELETE FROM development_database_query_history WHERE user_id = ?1 AND connection_id = ?2')
    .bind(userId, connectionId)
    .run()
}

export async function getSettings(db: D1Database, userId: string): Promise<DatabaseSettings> {
  const row = await db
    .prepare('SELECT history_limit FROM development_database_settings WHERE user_id = ?1')
    .bind(userId)
    .first<{ history_limit: number }>()
  const limit = Number(row?.history_limit)
  return {
    historyLimit:
      Number.isFinite(limit) && limit >= HISTORY_LIMIT_MIN && limit <= HISTORY_LIMIT_MAX
        ? Math.round(limit)
        : HISTORY_LIMIT_DEFAULT,
  }
}

export async function saveSettings(
  db: D1Database,
  userId: string,
  historyLimit: number,
  updatedAt: number,
): Promise<DatabaseSettings> {
  const limit = Math.min(HISTORY_LIMIT_MAX, Math.max(HISTORY_LIMIT_MIN, Math.round(historyLimit)))
  await db
    .prepare(
      `INSERT INTO development_database_settings (user_id, history_limit, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?3)
       ON CONFLICT(user_id) DO UPDATE
          SET history_limit = excluded.history_limit, updated_at = excluded.updated_at`,
    )
    .bind(userId, limit, updatedAt)
    .run()
  return { historyLimit: limit }
}

export async function insertExport(
  db: D1Database,
  userId: string,
  record: ExportInsert,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO development_database_exports
         (user_id, id, filename, format, r2_key, size, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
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
}

export async function findExport(
  db: D1Database,
  userId: string,
  id: string,
): Promise<ExportRecord | null> {
  const row = await db
    .prepare(
      `SELECT ${EXPORT_COLUMNS}
         FROM development_database_exports
        WHERE user_id = ?1 AND id = ?2`,
    )
    .bind(userId, id)
    .first<ExportRow>()
  return row ? rowToExport(row) : null
}

export async function listExports(
  db: D1Database,
  userId: string,
  limit = 50,
): Promise<ExportRecord[]> {
  const result = await db
    .prepare(
      `SELECT ${EXPORT_COLUMNS}
         FROM development_database_exports
        WHERE user_id = ?1
        ORDER BY created_at DESC, id DESC
        LIMIT ?2`,
    )
    .bind(userId, Math.max(1, Math.min(200, limit)))
    .all<ExportRow>()
  return (result.results ?? []).map(rowToExport)
}

export async function listExpiredExports(
  db: D1Database,
  userId: string,
  before: number,
): Promise<ExportRecord[]> {
  const result = await db
    .prepare(
      `SELECT ${EXPORT_COLUMNS}
         FROM development_database_exports
        WHERE user_id = ?1 AND created_at < ?2
        ORDER BY created_at ASC`,
    )
    .bind(userId, before)
    .all<ExportRow>()
  return (result.results ?? []).map(rowToExport)
}

export async function deleteExports(
  db: D1Database,
  userId: string,
  ids: readonly string[],
): Promise<number> {
  const uniqueIds = [...new Set(ids)]
  let deleted = 0
  // Keep the user id plus every file id below D1's bound-parameter ceiling. A cleanup batch may be
  // larger than one statement, and a failed later chunk leaves the earlier metadata removal intact.
  for (let offset = 0; offset < uniqueIds.length; offset += 80) {
    const chunk = uniqueIds.slice(offset, offset + 80)
    const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
    const result = await db
      .prepare(
        `DELETE FROM development_database_exports
          WHERE user_id = ?1 AND id IN (${placeholders})`,
      )
      .bind(userId, ...chunk)
      .run()
    deleted += Number(result.meta.changes ?? 0)
  }
  return deleted
}

export async function deleteExport(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM development_database_exports WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .run()
  return (result.meta.changes ?? 0) > 0
}
