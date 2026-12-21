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
import { MEMO_AUDIO_ATTACHMENT_SQL, MEMO_IMAGE_ATTACHMENT_SQL } from '../attachment-classification'
import { resolveMemoTimeZone } from '../timezone'
import { MEMO_COLUMNS, hydrateMemos, type MemoRow } from './hydrate'

const TAG_SEPARATOR = '\u001f'

/** Rows one scan reads before asking the evaluator, so an untranslatable filter stays bounded. */
const FILTER_SCAN_CHUNK = 32
const FILTER_SCAN_MAX_ROWS = FILTER_SCAN_CHUNK * 49

const TAGS_PROJECTION = `(SELECT GROUP_CONCAT(t.tag, char(31))
  FROM memos_tags t WHERE t.memo_id = i.id) AS tags_text`
const MEDIA_PROJECTION = `(SELECT EXISTS(SELECT 1 FROM memos_attachments a
  WHERE a.memo_id = i.id AND ${MEMO_IMAGE_ATTACHMENT_SQL})) AS has_image,
  (SELECT EXISTS(SELECT 1 FROM memos_attachments a
  WHERE a.memo_id = i.id AND ${MEMO_AUDIO_ATTACHMENT_SQL})) AS has_audio`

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
 * The position of a page: both ordinary and filtered queries use the last row's sort key.
 *
 * A filtered query may still evaluate some candidates in JavaScript, but resuming after the last
 * scanned row avoids rescanning the prefix. Legacy offset cursors remain readable once.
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

function afterCondition(
  after: MemoAfter,
  orderColumn: string,
  direction: 'ASC' | 'DESC',
  pinnedOrder: boolean,
): { sql: string; params: unknown[] } {
  const compare = direction === 'ASC' ? '>' : '<'
  if (pinnedOrder) {
    return {
      sql: `(i.pinned < ? OR (i.pinned = ? AND (${orderColumn} ${compare} ? OR (${orderColumn} = ? AND i.id ${compare} ?))))`,
      params: [after.pinned, after.pinned, after.time, after.time, after.id],
    }
  }
  return {
    sql: `(${orderColumn} ${compare} ? OR (${orderColumn} = ? AND i.id ${compare} ?))`,
    params: [after.time, after.time, after.id],
  }
}

function rowAfter(row: MemoRow, orderBy: MemoOrderField, order: MemoOrderDirection, pinnedOrder: boolean): MemoAfter {
  return {
    pinned: pinnedOrder ? (row.pinned ? 1 : 0) : 0,
    time: orderBy === 'updated' ? row.updated_at : row.created_at,
    id: row.id,
    orderBy,
    order,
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
 * Complete translations use one keyset page. Partial translations scan at most 5,000 candidates in
 * order, evaluate them in JavaScript, and resume after the last scanned row rather than rescanning the
 * account prefix. A scan that finds nothing within its budget fails explicitly instead of returning a
 * misleading empty page.
 */
async function listFiltered(
  db: D1Database,
  userId: string,
  options: {
    where: string
    params: unknown[]
    filter: string
    orderBySql: string
    orderBy: MemoOrderField
    order: MemoOrderDirection
    direction: 'ASC' | 'DESC'
    pinnedOrder: boolean
    after: MemoAfter | null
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
  const after = options.after
    ? afterCondition(options.after, options.orderBy === 'updated' ? 'i.updated_at' : 'i.created_at', options.direction, options.pinnedOrder)
    : null
  const where = [options.where, sql?.sql, after?.sql].filter(Boolean).join(' AND ')
  const params = [...options.params, ...(sql?.params ?? []), ...(after?.params ?? [])]

  if (plan.complete) {
    const paging = after ? 'LIMIT ?' : 'LIMIT ? OFFSET ?'
    const { results } = await db
      .prepare(
        `SELECT ${MEMO_COLUMNS}
           FROM memos_items i
          WHERE ${where}
          ORDER BY ${options.orderBySql}
          ${paging}`,
      )
      .bind(...params, options.limit + 1, ...(after ? [] : [options.offset]))
      .all<MemoRow>()
    const rows = results.slice(0, options.limit)
    const last = rows.at(-1)
    return {
      items: await hydrateMemos(db, userId, rows),
      nextCursor: results.length > options.limit && last
        ? encodeMemoCursor({ offset: 0, after: rowAfter(last, options.orderBy, options.order, options.pinnedOrder) })
        : null,
    }
  }

  const matched: MemoRow[] = []
  let scanned = 0
  let skipped = 0
  let lastScanned: MemoFilterRow | null = null
  let exhausted = false
  while (scanned < FILTER_SCAN_MAX_ROWS) {
    const remaining = FILTER_SCAN_MAX_ROWS - scanned
    const fetchSize = Math.min(FILTER_SCAN_CHUNK + 1, remaining + 1)
    const scanAfter: { sql: string; params: unknown[] } | null = lastScanned
      ? afterCondition(rowAfter(lastScanned, options.orderBy, options.order, options.pinnedOrder), options.orderBy === 'updated' ? 'i.updated_at' : 'i.created_at', options.direction, options.pinnedOrder)
      : after
    const scanWhere: string = [options.where, sql?.sql, scanAfter?.sql].filter(Boolean).join(' AND ')
    const scanParams: unknown[] = [...options.params, ...(sql?.params ?? []), ...(scanAfter?.params ?? [])]
    const { results }: { results: MemoFilterRow[] } = await db
      .prepare(
        `SELECT ${MEMO_COLUMNS}, ${TAGS_PROJECTION}, ${MEDIA_PROJECTION}
           FROM memos_items i
          WHERE ${scanWhere}
          ORDER BY ${options.orderBySql}
          LIMIT ?`,
      )
      .bind(...scanParams, fetchSize)
      .all<MemoFilterRow>()
    if (!results.length) break
    const candidates = results.slice(0, remaining)
    exhausted = results.length > remaining
    for (const row of candidates) {
      lastScanned = row
      if (!compiled.filter.matches(toFilterRecord(row), context)) continue
      if (skipped < options.offset) {
        skipped += 1
        continue
      }
      matched.push(row)
      if (matched.length > options.limit) break
    }
    scanned += candidates.length
    if (matched.length > options.limit || exhausted || results.length < fetchSize) break
  }
  if (exhausted && matched.length === 0) {
    throw ApiError.badRequest(
      `This filter requires scanning more than ${FILTER_SCAN_MAX_ROWS} memos; add a tag, space, date, or other indexed condition`,
    )
  }

  const rows = matched.slice(0, options.limit)
  const hasMore = matched.length > options.limit || exhausted
  const cursorRow = matched.length > options.limit ? rows.at(-1) : lastScanned
  const legacyOffset = !after && !exhausted && options.offset > 0
  return {
    items: await hydrateMemos(db, userId, rows),
    nextCursor: hasMore && cursorRow
      ? legacyOffset
        ? encodeMemoCursor({ offset: options.offset + rows.length, after: null })
        : encodeMemoCursor({ offset: 0, after: rowAfter(cursorRow, options.orderBy, options.order, options.pinnedOrder) })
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
    if (options.commentsOnly) {
      where.push('i.parent_id IS NOT NULL')
      where.push('NOT EXISTS (SELECT 1 FROM memos_items p WHERE p.id = i.parent_id AND p.encrypted = 1)')
    } else where.push('i.parent_id IS NULL')
  } else {
    params.push(options.parentId)
    where.push('i.parent_id = ?')
  }

  const filter = options.filter?.trim()
  if (cursor.after && (cursor.after.orderBy !== orderBy || cursor.after.order !== order)) {
    throw ApiError.badRequest('The cursor belongs to another ordering')
  }
  if (filter) {
    return listFiltered(db, userId, {
      where: where.join(' AND '),
      params,
      filter,
      orderBySql,
      orderBy,
      order,
      direction,
      pinnedOrder: Boolean(pinnedOrder),
      after: cursor.after,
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
