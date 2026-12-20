import type { MemoListResponse } from '@shared/memos/types'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { resolveMemoTimeZone } from './timezone'
import { MEMO_COLUMNS, hydrateMemos, type MemoRow } from './store/hydrate'

export interface MemoReviewOptions {
  mode: 'daily' | 'random'
  limit: number
  tz?: string
}

export interface MemoReviewResponse extends MemoListResponse {
  date: string
  todayCount: number
}

interface DateParts {
  year: number
  month: number
  day: number
}

function dateParts(timeZone: string, at: number): DateParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(at))
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
  }
}

function utcSeconds(parts: DateParts): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day) / 1000
}

function localMidnight(timeZone: string, parts: DateParts): number {
  const target = utcSeconds(parts)
  let guess = target
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const actual = utcSeconds(dateParts(timeZone, guess * 1000))
    guess += target - actual
  }
  return guess
}

function dayKey(parts: DateParts): string {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

export async function getMemoReview(
  db: D1Database,
  userId: string,
  options: MemoReviewOptions,
  now = Math.floor(Date.now() / 1000),
): Promise<MemoReviewResponse> {
  const timeZone = resolveMemoTimeZone(options.tz)
  const limit = Math.max(1, Math.min(100, options.limit))
  if (options.mode === 'random') {
    const { results } = await db
      .prepare(
        `SELECT ${MEMO_COLUMNS} FROM memos_items i
          WHERE i.user_id = ?1 AND i.state = 'normal' AND i.parent_id IS NULL AND i.deleted_at IS NULL
          ORDER BY RANDOM() LIMIT ?2`,
      )
      .bind(userId, limit)
      .all<MemoRow>()
    const rows = results.slice(0, limit)
    return {
      items: await hydrateMemos(db, userId, rows),
      nextCursor: null,
      date: dayKey(dateParts(timeZone, now * 1000)),
      todayCount: 0,
    }
  }

  const today = dateParts(timeZone, now * 1000)
  const start = localMidnight(timeZone, today)
  const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1))
  const end = localMidnight(timeZone, {
    year: tomorrow.getUTCFullYear(),
    month: tomorrow.getUTCMonth() + 1,
    day: tomorrow.getUTCDate(),
  })
  const { results: todayRows } = await db
    .prepare(
      `SELECT ${MEMO_COLUMNS} FROM memos_items i
        WHERE i.user_id = ?1 AND i.state = 'normal' AND i.parent_id IS NULL AND i.deleted_at IS NULL
          AND i.created_at >= ?2 AND i.created_at < ?3
        ORDER BY i.created_at ASC, i.id ASC LIMIT ?4`,
    )
    .bind(userId, start, end, limit)
    .all<MemoRow>()
  const todayTotal = await db
    .prepare(
      `SELECT COUNT(*) AS count FROM memos_items i
        WHERE i.user_id = ?1 AND i.state = 'normal' AND i.parent_id IS NULL AND i.deleted_at IS NULL
          AND i.created_at >= ?2 AND i.created_at < ?3`,
    )
    .bind(userId, start, end)
    .first<{ count: number }>()
  const rows = [...todayRows]
  if (rows.length < limit) {
    const { results: older } = await db
      .prepare(
        `SELECT ${MEMO_COLUMNS} FROM memos_items i
          WHERE i.user_id = ?1 AND i.state = 'normal' AND i.parent_id IS NULL AND i.deleted_at IS NULL
            AND i.created_at < ?2
          ORDER BY RANDOM() LIMIT ?3`,
      )
      .bind(userId, start, limit - rows.length)
      .all<MemoRow>()
    rows.push(...older)
  }
  return {
    items: await hydrateMemos(db, userId, rows),
    nextCursor: null,
    date: dayKey(today),
    todayCount: todayTotal?.count ?? todayRows.length,
  }
}

export async function getRelatedMemos(
  db: D1Database,
  userId: string,
  memoId: string,
  limit: number,
): Promise<MemoListResponse> {
  if (!isValidId(memoId)) throw ApiError.badRequest('memoId must be a valid id')
  const source = await db
    .prepare('SELECT id FROM memos_items WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL')
    .bind(memoId, userId)
    .first<{ id: string }>()
  if (!source) throw ApiError.notFound('Memo not found')
  const safeLimit = Math.max(1, Math.min(100, limit))
  const { results } = await db
    .prepare(
      `SELECT ${MEMO_COLUMNS},
              COUNT(DISTINCT t.tag) AS shared_tags,
              MAX(CASE WHEN r.memo_id IS NOT NULL THEN 1 ELSE 0 END) AS linked
         FROM memos_items i
         LEFT JOIN memos_tags t ON t.memo_id = i.id
           AND t.tag IN (SELECT tag FROM memos_tags WHERE memo_id = ?2)
         LEFT JOIN memos_relations r
           ON (r.memo_id = ?2 AND r.related_memo_id = i.id)
           OR (r.related_memo_id = ?2 AND r.memo_id = i.id)
        WHERE i.user_id = ?1 AND i.id <> ?2 AND i.state = 'normal'
          AND i.parent_id IS NULL AND i.deleted_at IS NULL
          AND (t.tag IS NOT NULL OR r.memo_id IS NOT NULL)
        GROUP BY i.id
        ORDER BY linked DESC, shared_tags DESC, i.updated_at DESC, i.id DESC
        LIMIT ?3`,
    )
    .bind(userId, memoId, safeLimit)
    .all<MemoRow>()
  return {
    items: await hydrateMemos(db, userId, results.slice(0, safeLimit)),
    nextCursor: null,
  }
}
