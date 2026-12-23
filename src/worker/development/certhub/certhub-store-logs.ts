import { newId } from '../../lib/id'
import type { CerthubApiLogView } from '@shared/development/certhub/types'

interface ApiLogRow {
  id: string
  token_id: string
  method: string
  path: string
  status: number
  duration_ms: number
  error_code: string | null
  created_at: number
}

export async function insertApiLog(
  db: D1Database,
  entry: {
    userId: string
    tokenId: string
    method: string
    path: string
    status: number
    durationMs: number
    errorCode: string | null
  },
): Promise<void> {
  await db.prepare(`INSERT INTO development_certhub_api_logs (
    user_id, id, token_id, method, path, status, duration_ms, error_code, created_at
  ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)`)
    .bind(
      entry.userId,
      newId(),
      entry.tokenId,
      entry.method,
      entry.path.slice(0, 200),
      entry.status,
      Math.max(0, Math.round(entry.durationMs)),
      entry.errorCode,
      Date.now(),
    ).run()
}

export async function listApiLogs(
  db: D1Database,
  userId: string,
  options: { tokenId?: string; limit?: number } = {},
): Promise<CerthubApiLogView[]> {
  const limit = Math.min(100, Math.max(1, options.limit ?? 50))
  const { results } = options.tokenId
    ? await db.prepare(`SELECT id, token_id, method, path, status, duration_ms, error_code, created_at
        FROM development_certhub_api_logs WHERE user_id = ?1 AND token_id = ?2
        ORDER BY created_at DESC, id DESC LIMIT ?3`)
      .bind(userId, options.tokenId, limit).all<ApiLogRow>()
    : await db.prepare(`SELECT id, token_id, method, path, status, duration_ms, error_code, created_at
        FROM development_certhub_api_logs WHERE user_id = ?1
        ORDER BY created_at DESC, id DESC LIMIT ?2`)
      .bind(userId, limit).all<ApiLogRow>()
  return results.map((row) => ({
    id: row.id,
    tokenId: row.token_id,
    method: row.method,
    path: row.path,
    status: row.status,
    durationMs: row.duration_ms,
    errorCode: row.error_code,
    createdAt: row.created_at,
  }))
}