/** Row value builders and change detection for RSS batch writes. */
import { type RssFeed, type RssGroup, type RssLibrary } from '@shared/rss/model'
import { libraryMarkRows, RSS_LIST_MARK_KINDS, type RssMarkKind } from '@shared/rss/marks'
import { PARAM_BUDGET, STATEMENT_BUDGET, SqlValue, RowSpec } from './rss-store-types'

export interface RssStatement {
  sql: string
  params: (string | number | null)[]
}
export function upserts(spec: RowSpec, userId: string, values: SqlValue[][]): RssStatement[] {
  if (!values.length) return []
  const columns = ['user_id', ...spec.columns]
  const per = columns.length
  const fit = Math.max(1, Math.floor(PARAM_BUDGET / per))
  const out: RssStatement[] = []
  for (let start = 0; start < values.length; start += fit) {
    const chunk = values.slice(start, start + fit)
    const rows = chunk.map((_row, j) => `(${columns.map((_column, i) => `?${j * per + i + 1}`).join(', ')})`)
    const conflict = spec.replace === false
      ? ` ON CONFLICT(${['user_id', ...spec.key].join(', ')}) DO UPDATE SET ${spec.columns
        .filter(column => !spec.key.includes(column))
        .map(column => `${column} = excluded.${column}`).join(', ')}`
      : ''
    const verb = spec.replace === false ? 'INSERT' : 'INSERT OR REPLACE'
    out.push({
      sql: `${verb} INTO ${spec.table} (${columns.join(', ')}) VALUES ${rows.join(', ')}${conflict}`,
      params: chunk.map(row => [userId, ...row]).flat(),
    })
  }
  return out
}

export function deletes(spec: RowSpec, userId: string, keys: SqlValue[][]): RssStatement[] {
  if (!keys.length) return []
  if (!spec.key.length) return [{ sql: `DELETE FROM ${spec.table} WHERE user_id = ?1`, params: [userId] }]
  const columns = ['user_id', ...spec.key]
  const per = columns.length
  const fit = Math.max(1, Math.floor(PARAM_BUDGET / per))
  const out: RssStatement[] = []
  for (let start = 0; start < keys.length; start += fit) {
    const chunk = keys.slice(start, start + fit)
    const arms = chunk.map((_row, j) => `(${columns.map((column, i) => `${column} = ?${j * per + i + 1}`).join(' AND ')})`)
    out.push({ sql: `DELETE FROM ${spec.table} WHERE ${arms.join(' OR ')}`, params: chunk.map(row => [userId, ...row]).flat() })
  }
  return out
}

export async function runBatches(db: D1Database, statements: readonly RssStatement[]): Promise<void> {
  for (let start = 0; start < statements.length; start += STATEMENT_BUDGET) {
    const chunk = statements.slice(start, start + STATEMENT_BUDGET)
    await db.batch(chunk.map(item => db.prepare(item.sql).bind(...item.params)))
  }
}


export function feedValues(feed: RssFeed): SqlValue[] {
  return [
    feed.id, feed.url, feed.title, feed.siteUrl, feed.imageUrl, feed.groupId, feed.order,
    feed.updatedAt, feed.lastAttemptAt, feed.error, feed.errorCount, feed.lastErrorAt, feed.etag,
    feed.lastModified, feed.paused ? 1 : 0, feed.pinned ? 1 : 0, feed.titleLocked ? 1 : 0,
    feed.readBefore ?? 0,
  ]
}

export function groupValues(group: RssGroup): SqlValue[] {
  return [
    group.id, group.parentId, group.name, group.position, group.collapsed ? 1 : 0, group.icon,
    group.color, group.createdAt, group.updatedAt,
  ]
}

/**
 * The mark rows a library implies.
 *
 * `keep` is what is already stored, so a full save does not churn rows it merely re-ordered: a list
 * mark's position is the reader's newest-first order, and rewriting five thousand rows to say the
 * same thing in another order is slow and pointless. A list mark that is new gets a small negative
 * `at` counting up from zero, which is what lets a library migrating out of the JSON blob keep its
 * order, while a mark made from now on carries a real clock and sorts ahead of all of them.
 */
export function markValues(library: RssLibrary, keep: Map<string, number>): SqlValue[][] {
  const seen: Partial<Record<RssMarkKind, number>> = {}
  return libraryMarkRows(library).map((row) => {
    const position = seen[row.kind] ?? 0
    seen[row.kind] = position + 1
    const list = (RSS_LIST_MARK_KINDS as readonly string[]).includes(row.kind)
    const at = list ? keep.get(`${row.kind}|${row.entryId}`) ?? -position : row.at
    return [row.kind, row.entryId, row.value, at]
  })
}

export function tagValues(library: RssLibrary): SqlValue[][] {
  return library.feeds.flatMap(feed => feed.tags.map(tag => [feed.id, tag] as SqlValue[]))
}

export function normaliseStored(value: unknown): SqlValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return Number(value)
  return value as SqlValue
}

/** The key columns lead `columns` for every row defined here, so a lookup is enough. */
export function rowKey(spec: RowSpec, values: readonly SqlValue[]): string {
  return spec.key.map(column => String(values[spec.columns.indexOf(column)] ?? '')).join('|')
}

export function storedValues(spec: RowSpec, row: Record<string, unknown>): SqlValue[] {
  return spec.columns.map(column => normaliseStored(row[column]))
}

/** A stored column and the value the library wants agree when neither side needs a cast. */
export function sameValue(stored: SqlValue, wanted: SqlValue): boolean {
  if (stored === null) return wanted === null || wanted === '' || wanted === 0
  if (typeof wanted === 'number') return Number(stored) === wanted
  if (typeof wanted === 'string') return String(stored) === wanted
  return stored === wanted
}

export function isChanged(spec: RowSpec, row: Record<string, unknown>, wanted: SqlValue[]): boolean {
  const stored = storedValues(spec, row)
  return wanted.some((value, index) => !sameValue(stored[index] ?? null, value))
}
