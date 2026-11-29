import { ApiError } from '../lib/errors'

export interface MemoChange {
  seq: number
  kind: string
  memoId: string | null
  at: number
}

const CHANGE_PAGE_SIZE = 100

export async function listMemoChanges(
  db: D1Database,
  userId: string,
  since: number,
): Promise<{ changes: MemoChange[]; nextCursor: number }> {
  if (!Number.isSafeInteger(since) || since < 0) throw ApiError.badRequest('since must be a non-negative integer')
  const { results } = await db
    .prepare(
      `SELECT seq, kind, memo_id, at FROM memos_changes
        WHERE user_id = ?1 AND seq > ?2
        ORDER BY seq ASC
        LIMIT ?3`,
    )
    .bind(userId, since, CHANGE_PAGE_SIZE + 1)
    .all<{ seq: number; kind: string; memo_id: string | null; at: number }>()
  const rows = results.slice(0, CHANGE_PAGE_SIZE)
  return {
    changes: rows.map((row) => ({ seq: row.seq, kind: row.kind, memoId: row.memo_id, at: row.at })),
    nextCursor: rows.at(-1)?.seq ?? since,
  }
}
