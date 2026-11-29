import {
  MEMO_MAX_PAGE_SIZE,
  MEMO_PAGE_SIZE,
} from '@shared/memos/constants'
import { compileMemoFilter, prepareMemoFilter, type MemoFilterRecord } from '@shared/memos/filter'
import { planMemoFilterSql } from './filter-sql'
import type {
  MemoListResponse,
  MemoOrderDirection,
  MemoOrderField,
  MemoState,
  MemoVisibility,
} from '@shared/memos/types'
import { utf8ByteLength } from '@shared/text-utils'
import { fromBase64, fromUtf8, toBase64, utf8 } from '../../lib/encoding'
import { ApiError } from '../../lib/errors'
import { resolveMemoTimeZone } from '../timezone'
import { MEMO_COLUMNS, hydrateMemos, type MemoRow } from './hydrate'

const TAG_SEPARATOR = '\u001f'

/** Rows one scan reads before asking the evaluator, so an untranslatable filter stays bounded. */
const FILTER_SCAN_CHUNK = 2_000

const TAGS_PROJECTION = `(SELECT GROUP_CONCAT(t.tag, char(31))
  FROM memos_tags t WHERE t.memo_id = i.id) AS tags_text`
const MEDIA_PROJECTION = `(SELECT EXISTS(SELECT 1 FROM memos_attachments a
  WHERE a.memo_id = i.id AND a.mime LIKE 'image/%')) AS has_image,
  (SELECT EXISTS(SELECT 1 FROM memos_attachments a
  WHERE a.memo_id = i.id AND a.mime LIKE 'audio/%')) AS has_audio`

interface MemoFilterRow extends MemoRow {
  tags_text: string | null
  has_image: number
  has_audio: number
}

export interface MemoListOptions {
  state?: MemoState
  spaceId?: string | null
  parentId?: string
  commentsOnly?: boolean
  filter?: string
  orderBy?: MemoOrderField
  order?: MemoOrderDirection
  cursor?: string | null
  limit?: number
  tz?: string
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

export function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.min(MEMO_MAX_PAGE_SIZE, Math.max(1, Math.trunc(value)))
}

interface MemoAfter {
  pinned: number
  time: number
  id: string
  orderBy: MemoOrderField
  order: MemoOrderDirection
}

interface MemoCursor {
  offset: number
  after: MemoAfter | null
}

/**
 * The position of a page: keyset for the ordinary feed, offset for a compiled filter.
 *
 * An offset cursor shifts when a memo is written while the reader pages, so a page can repeat a row
 * or skip one. The feed records the last row's `(pinned, time, id)` and asks for what sorts after it.
 * A filtered page keeps the offset because its ordering is decided by SQL that may shift with the
 * filter, and the cursor names those cases so a mismatched one is refused rather than answered twice.
 */
function encodeMemoCursor(cursor: MemoCursor): string {
  return toBase64(utf8(JSON.stringify(cursor)))
}

function decodeMemoCursor(cursor: string | null | undefined): MemoCursor {
  if (!cursor) return { offset: 0, after: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(fromUtf8(fromBase64(cursor))) as unknown
  } catch {
    throw ApiError.badRequest('Invalid cursor')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw ApiError.badRequest('Invalid cursor')
  }
  const record = parsed as { offset?: unknown; after?: unknown }
  const after = record.after
  if (after === undefined || after === null) {
    const offset = record.offset
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
      throw ApiError.badRequest('Invalid cursor')
    }
    return { offset, after: null }
  }
  if (!after || typeof after !== 'object' || Array.isArray(after)) {
    throw ApiError.badRequest('Invalid cursor')
  }
  const position = after as Record<string, unknown>
  if (
    typeof position.pinned !== 'number' || (position.pinned !== 0 && position.pinned !== 1)
    || typeof position.time !== 'number' || !Number.isInteger(position.time)
    || typeof position.id !== 'string' || !position.id
    || (position.orderBy !== 'created' && position.orderBy !== 'updated')
    || (position.order !== 'asc' && position.order !== 'desc')
  ) {
    throw ApiError.badRequest('Invalid cursor')
  }
  return {
    offset: 0,
    after: {
      pinned: position.pinned,
      time: position.time,
      id: position.id,
      orderBy: position.orderBy,
      order: position.order,
    },
  }
}

function toFilterRecord(row: MemoFilterRow): MemoFilterRecord {
  return {
    id: row.id,
    creatorId: row.user_id,
    content: row.content,
    tags: row.tags_text ? row.tags_text.split(TAG_SEPARATOR).filter(Boolean) : [],
    visibility: row.visibility.toUpperCase() as MemoVisibility,
    pinned: Boolean(row.pinned),
    spaceId: row.space_id,
    size: utf8ByteLength(row.content),
    hasLink: Boolean(row.has_link),
    hasCode: Boolean(row.has_code),
    hasTaskList: Boolean(row.has_task_list),
    hasIncompleteTasks: Boolean(row.has_incomplete_tasks),
    hasLocation: Boolean(row.has_location),
    hasImage: Boolean(row.has_image),
    hasAudio: Boolean(row.has_audio),
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/**
 * The filter query, answered by SQL where SQL can answer it.
 *
 * A filter the compiler translated exactly is one query with the page's own LIMIT/OFFSET. Anything
 * else is narrowed by whatever part did translate and scanned in chunks, so the evaluator still sees
 * every candidate but the account's whole body is never loaded for one page. The previous ceiling
 * refused such a filter outright; scanning in order with the same cursor keeps a large account readable.
 */
async function listFiltered(
  db: D1Database,
  userId: string,
  options: {
    where: string
    params: unknown[]
    filter: string
    orderBySql: string
    offset: number
    limit: number
    tz: string | undefined
  },
): Promise<MemoListResponse> {
  const prepared = prepareMemoFilter(options.filter)
  if (!prepared.ok) {
    throw ApiError.badRequest(
      `Invalid filter: ${prepared.error.message} (position ${prepared.error.position})`,
    )
  }
  const compiled = compileMemoFilter(options.filter)
  if (!compiled.ok) {
    throw ApiError.badRequest(
      `Invalid filter: ${compiled.error.message} (position ${compiled.error.position})`,
    )
  }
  const context = {
    viewerId: userId,
    now: nowSeconds(),
    timeZone: resolveMemoTimeZone(options.tz),
  }
  const plan = planMemoFilterSql(prepared.ast, userId, context.now)
  const sql = plan.complete ?? plan.pushdown
  const where = sql ? `${options.where} AND ${sql.sql}` : options.where
  const params = [...options.params, ...(sql?.params ?? [])]

  if (plan.complete) {
    const { results } = await db
      .prepare(
        `SELECT ${MEMO_COLUMNS}
           FROM memos_items i
          WHERE ${where}
          ORDER BY ${options.orderBySql}
          LIMIT ? OFFSET ?`,
      )
      .bind(...params, options.limit + 1, options.offset)
      .all<MemoRow>()
    const rows = results.slice(0, options.limit)
    return {
      items: await hydrateMemos(db, userId, rows),
      nextCursor: results.length > options.limit
        ? encodeMemoCursor({ offset: options.offset + rows.length, after: null })
        : null,
    }
  }

  // A partial (or absent) translation: walk the candidates in order, let the evaluator decide, and
  // keep the order's own notion of the page. `offset` counts matched rows, the same unit the cursor
  // encodes on the way out.
  const matched: MemoRow[] = []
  let scanned = 0
  let skipped = 0
  for (;;) {
    const { results } = await db
      .prepare(
        `SELECT ${MEMO_COLUMNS}, ${TAGS_PROJECTION}, ${MEDIA_PROJECTION}
           FROM memos_items i
          WHERE ${where}
          ORDER BY ${options.orderBySql}
          LIMIT ? OFFSET ?`,
      )
      .bind(...params, FILTER_SCAN_CHUNK, scanned)
      .all<MemoFilterRow>()
    if (!results.length) break
    for (const row of results) {
      if (!compiled.filter.matches(toFilterRecord(row), context)) continue
      if (skipped < options.offset) {
        skipped += 1
        continue
      }
      matched.push(row)
      if (matched.length > options.limit) break
    }
    scanned += results.length
    if (matched.length > options.limit || results.length < FILTER_SCAN_CHUNK) break
  }

  const rows = matched.slice(0, options.limit)
  return {
    items: await hydrateMemos(db, userId, rows),
    nextCursor: matched.length > options.limit
      ? encodeMemoCursor({ offset: options.offset + rows.length, after: null })
      : null,
  }
}

export async function listMemos(
  db: D1Database,
  userId: string,
  options: MemoListOptions,
): Promise<MemoListResponse> {
  const state = options.state ?? 'normal'
  const direction = options.order === 'asc' ? 'ASC' : 'DESC'
  const orderBy = options.orderBy ?? 'created'
  const order = options.order ?? 'desc'
  const orderColumn = orderBy === 'updated' ? 'i.updated_at' : 'i.created_at'
  const pinnedOrder = state === 'archived' || options.parentId !== undefined ? '' : 'i.pinned DESC, '
  const orderBySql = `${pinnedOrder}${orderColumn} ${direction}, i.id ${direction}`
  const cursor = decodeMemoCursor(options.cursor)
  const limit = normalizeLimit(options.limit, MEMO_PAGE_SIZE)
  const timeZone = resolveMemoTimeZone(options.tz)

  // Anonymous placeholders so a compiled filter can append its own parameters in order.
  const where = ['i.user_id = ?', 'i.state = ?', 'i.deleted_at IS NULL']
  const params: unknown[] = [userId, state]
  if (options.spaceId === null) {
    where.push('i.space_id IS NULL')
  } else if (options.spaceId !== undefined) {
    params.push(options.spaceId)
    where.push('i.space_id = ?')
  }
  if (options.parentId === undefined) {
    if (options.commentsOnly) where.push('i.parent_id IS NOT NULL')
    else where.push('i.parent_id IS NULL')
  } else {
    params.push(options.parentId)
    where.push('i.parent_id = ?')
  }

  const filter = options.filter?.trim()
  if (filter) {
    if (cursor.after) throw ApiError.badRequest('A filtered page cannot resume from this cursor')
    return listFiltered(db, userId, {
      where: where.join(' AND '),
      params,
      filter,
      orderBySql,
      offset: cursor.offset,
      limit,
      tz: timeZone,
    })
  }

  const whereSql = [...where]
  const bind = [...params]
  if (cursor.after) {
    const after = cursor.after
    if (after.orderBy !== orderBy || after.order !== order) {
      throw ApiError.badRequest('The cursor belongs to another ordering')
    }
    const compare = direction === 'ASC' ? '>' : '<'
    if (pinnedOrder) {
      whereSql.push(
        `(i.pinned < ? OR (i.pinned = ? AND (${orderColumn} ${compare} ? OR (${orderColumn} = ? AND i.id ${compare} ?))))`,
      )
      bind.push(after.pinned, after.pinned, after.time, after.time, after.id)
    } else {
      whereSql.push(`(${orderColumn} ${compare} ? OR (${orderColumn} = ? AND i.id ${compare} ?))`)
      bind.push(after.time, after.time, after.id)
    }
  }

  const { results } = await db
    .prepare(
      `SELECT ${MEMO_COLUMNS}
         FROM memos_items i
        WHERE ${whereSql.join(' AND ')}
        ORDER BY ${orderBySql}
        LIMIT ?`,
    )
    .bind(...bind, limit + 1)
    .all<MemoRow>()

  const rows = results.slice(0, limit)
  const last = rows.at(-1)
  return {
    items: await hydrateMemos(db, userId, rows),
    nextCursor: results.length > limit && last
      ? encodeMemoCursor({
          offset: 0,
          after: {
            pinned: pinnedOrder ? (last.pinned ? 1 : 0) : 0,
            time: orderBy === 'updated' ? last.updated_at : last.created_at,
            id: last.id,
            orderBy,
            order,
          },
        })
      : null,
  }
}
