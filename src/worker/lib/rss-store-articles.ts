/** Server-side RSS article persistence, backup and query operations. */
import { upserts } from './rss-store-write'
import { normaliseEntry, RSS_LIMITS, type RssEntry } from '@shared/rss/model'
import { RSS_ARTICLE_WEBHOOK_TRIGGER } from '../db/schema'
import { SqlValue, ARTICLE_ROW } from './rss-store-types'

export interface ArticleRow {
  feed_id: string
  entry_id: string
  title: string
  link: string
  author: string
  published_ts: number | null
  summary: string
  content: string
  content_released: number
  image_url: string
  audio_url: string
  duration: number | null
  episode: number | null
  season: number | null
  fetched_at: number
}

export function articleValues(entry: RssEntry, fetchedAt: number): SqlValue[] {
  return [
    entry.id, entry.feedId, entry.title, entry.link, entry.author, entry.publishedTs,
    entry.summary, entry.content, entry.contentReleased ? 1 : 0, entry.imageUrl, entry.audioUrl, entry.duration ?? null,
    entry.episode ?? null, entry.season ?? null, entry.fetchedAt ?? fetchedAt,
  ]
}

/** Server-side article storage: metadata and bounded bodies in D1 for cross-device reading. */
export async function saveServerRssArticles(db: D1Database, userId: string, feedId: string, entries: readonly RssEntry[], fetchedAt = Date.now()): Promise<number> {
  const statements = [
    ...upserts(ARTICLE_ROW, userId, entries.map(entry => articleValues({ ...entry, feedId }, fetchedAt))),
    {
      sql: `DELETE FROM rss_article WHERE rowid IN (
        SELECT rowid FROM (
          SELECT rowid, protected, ROW_NUMBER() OVER (
            ORDER BY protected DESC, published_ts DESC, fetched_at DESC, entry_id ASC
          ) AS rank
            FROM (
              SELECT a.rowid, a.published_ts, a.fetched_at, a.entry_id,
                     CASE WHEN EXISTS (
                       SELECT 1 FROM rss_mark m
                        WHERE m.user_id = a.user_id AND m.entry_id = a.entry_id AND m.kind IN ('star', 'later')
                     ) THEN 1 ELSE 0 END AS protected
                FROM rss_article a WHERE a.user_id = ?1 AND a.feed_id = ?2
            )
        ) WHERE rank > ?3
      )`,
      params: [userId, feedId, RSS_LIMITS.entriesPerFeed],
    },
    {
      sql: `UPDATE rss_article SET content = '', content_released = 1
        WHERE rowid IN (
          SELECT rowid FROM (
            SELECT rowid, SUM(row_bytes) OVER (
              ORDER BY published_ts DESC, fetched_at DESC, entry_id ASC ROWS UNBOUNDED PRECEDING
            ) AS chars
              FROM (
                SELECT rowid, published_ts, fetched_at, entry_id,
                       length(CAST(content AS BLOB)) + length(CAST(summary AS BLOB)) + length(CAST(title AS BLOB)) AS row_bytes
                  FROM rss_article
                 WHERE user_id = ?1 AND feed_id = ?2
                   AND EXISTS (
                     SELECT 1 FROM rss_mark m
                      WHERE m.user_id = rss_article.user_id AND m.entry_id = rss_article.entry_id AND m.kind IN ('star', 'later')
                   )
              )
          ) WHERE chars > ?3
        )`,
      params: [userId, feedId, RSS_LIMITS.feedBytes],
    },
    {
      sql: `DELETE FROM rss_article WHERE rowid IN (
        SELECT rowid FROM (
          SELECT rowid, protected, SUM(row_bytes) OVER (
            ORDER BY protected DESC, published_ts DESC, fetched_at DESC, entry_id ASC ROWS UNBOUNDED PRECEDING
          ) AS chars
            FROM (
              SELECT a.rowid, a.published_ts, a.fetched_at, a.entry_id,
                     CASE WHEN EXISTS (
                       SELECT 1 FROM rss_mark m
                        WHERE m.user_id = a.user_id AND m.entry_id = a.entry_id AND m.kind IN ('star', 'later')
                     ) THEN 1 ELSE 0 END AS protected,
                     length(CAST(a.content AS BLOB)) + length(CAST(a.summary AS BLOB)) + length(CAST(a.title AS BLOB)) AS row_bytes
                FROM rss_article a WHERE a.user_id = ?1 AND a.feed_id = ?2
            )
        ) WHERE protected = 0 AND chars > ?3
      )`,
      params: [userId, feedId, RSS_LIMITS.feedBytes],
    },
  ]
  await db.batch(statements.map(statement => db.prepare(statement.sql).bind(...statement.params)))
  const kept = await db.prepare('SELECT COUNT(*) AS count FROM rss_article WHERE user_id = ?1 AND feed_id = ?2')
    .bind(userId, feedId).first<{ count: number }>()
  return Number(kept?.count ?? 0)
}

export function articleFromRow(row: ArticleRow): RssEntry | null {
  return normaliseEntry({
    id: row.entry_id,
    title: row.title,
    link: row.link,
    author: row.author,
    publishedTs: row.published_ts,
    summary: row.summary,
    content: row.content,
    contentReleased: Number(row.content_released) === 1,
    fetchedAt: row.fetched_at,
    imageUrl: row.image_url,
    audioUrl: row.audio_url,
    duration: row.duration,
    episode: row.episode,
    season: row.season,
  }, row.feed_id)
}

export async function loadServerRssArticles(db: D1Database, userId: string, feedId: string): Promise<RssEntry[]> {
  const { results } = await db.prepare(
    `SELECT feed_id, entry_id, title, link, author, published_ts, summary, content, content_released, image_url, audio_url, duration, episode, season, fetched_at
       FROM rss_article WHERE user_id = ?1 AND feed_id = ?2
      ORDER BY published_ts DESC, fetched_at DESC, entry_id ASC LIMIT ?3`,
  ).bind(userId, feedId, RSS_LIMITS.entriesPerFeed + RSS_LIMITS.favorites + RSS_LIMITS.readLater).all<ArticleRow>()
  return results.map(articleFromRow).filter((entry): entry is RssEntry => entry !== null)
}

/**
 * Raw article bytes a backup export may read from D1 before it stops accumulating rows.
 *
 * Kept below the backup's 10 MB JSON ceiling so the library, JSON punctuation and escaping still
 * fit, and so the worker's memory stays bounded when an account holds far more than one backup.
 */
export const RSS_BACKUP_ROW_BUDGET_BYTES = 6 * 1024 * 1024

export interface RssArticleBackupPage {
  entries: RssEntry[]
  /** True when the account holds more rows than the byte budget or the backup ceiling allows. */
  truncated: boolean
}

export async function loadServerRssArticleBackup(
  db: D1Database,
  userId: string,
  includeContent: boolean,
  feedId = '',
  rowBudget = RSS_BACKUP_ROW_BUDGET_BYTES,
): Promise<RssArticleBackupPage> {
  const content = includeContent ? 'a.content' : "'' AS content"
  const scope = feedId ? 'AND a.feed_id = ?2' : ''
  const budget = feedId ? '?3' : '?2'
  const { results } = await db.prepare(
    `WITH sized AS (
       SELECT a.feed_id, a.entry_id, a.title, a.link, a.author, a.published_ts, a.summary,
              ${content}, a.content_released, a.image_url, a.audio_url, a.duration, a.episode, a.season, a.fetched_at,
              SUM(length(CAST(a.content AS BLOB)) + length(CAST(a.summary AS BLOB)) + length(CAST(a.title AS BLOB)) + 128) OVER (
                ORDER BY a.feed_id ASC, a.published_ts DESC, a.fetched_at DESC, a.entry_id ASC ROWS UNBOUNDED PRECEDING
              ) AS running_bytes,
              COUNT(*) OVER () AS total_rows
         FROM rss_article a
         JOIN rss_feed f ON f.user_id = a.user_id AND f.id = a.feed_id
        WHERE a.user_id = ?1 ${scope}
     )
     SELECT feed_id, entry_id, title, link, author, published_ts, summary, content, content_released, image_url, audio_url, duration, episode, season, fetched_at, total_rows
       FROM sized
      WHERE running_bytes <= ${budget}
      ORDER BY feed_id ASC, published_ts DESC, fetched_at DESC, entry_id ASC
      LIMIT ${RSS_LIMITS.feeds * RSS_LIMITS.entriesPerFeed}`,
  ).bind(...(feedId ? [userId, feedId, rowBudget] : [userId, rowBudget])).all<ArticleRow & { total_rows: number }>()
  const entries = results.map(articleFromRow).filter((entry): entry is RssEntry => entry !== null)
  const total = Number(results[0]?.total_rows ?? 0)
  return { entries, truncated: total > results.length }
}

/** Replace one account's articles without publishing restore rows as new-article webhooks. */
export async function restoreServerRssArticles(db: D1Database, userId: string, entries: readonly RssEntry[]): Promise<number> {
  const carried = JSON.stringify(entries)
  await db.batch([
    db.prepare('DROP TRIGGER IF EXISTS rss_article_webhook'),
    db.prepare('DELETE FROM rss_article WHERE user_id = ?1').bind(userId),
    db.prepare(
      `INSERT INTO rss_article
         (user_id, feed_id, entry_id, title, link, author, published_ts, summary, content,
          content_released, image_url, audio_url, duration, episode, season, fetched_at)
       SELECT ?1,
              json_extract(value, '$.feedId'), json_extract(value, '$.id'),
              json_extract(value, '$.title'), json_extract(value, '$.link'),
              json_extract(value, '$.author'), json_extract(value, '$.publishedTs'),
              json_extract(value, '$.summary'), json_extract(value, '$.content'),
              COALESCE(json_extract(value, '$.contentReleased'), 0),
              json_extract(value, '$.imageUrl'), json_extract(value, '$.audioUrl'),
              json_extract(value, '$.duration'), json_extract(value, '$.episode'),
              json_extract(value, '$.season'), COALESCE(json_extract(value, '$.fetchedAt'), 0)
         FROM json_each(?2)`,
    ).bind(userId, carried),
    db.prepare(RSS_ARTICLE_WEBHOOK_TRIGGER),
  ])
  return entries.length
}

export type RssArticleField = 'any' | 'title' | 'summary' | 'content' | 'author'
export type RssArticleMarkFilter = 'unread' | 'starred' | 'later'

export interface RssArticleQuery {
  feedId?: string
  query?: string
  field?: RssArticleField
  author?: string
  from?: number
  to?: number
  mark?: RssArticleMarkFilter
  limit?: number
}

export interface RssArticlePage {
  entries: RssEntry[]
  total: number
}

export const ARTICLE_COLUMNS = 'feed_id, entry_id, title, link, author, published_ts, summary, content, content_released, image_url, audio_url, duration, episode, season, fetched_at'
export const ARTICLE_FIELDS: Record<RssArticleField, string> = {
  any: '(instr(lower(title), lower(?)) > 0 OR instr(lower(summary), lower(?)) > 0 OR instr(lower(content), lower(?)) > 0 OR instr(lower(author), lower(?)) > 0)',
  title: 'instr(lower(title), lower(?)) > 0',
  summary: 'instr(lower(summary), lower(?)) > 0',
  content: 'instr(lower(content), lower(?)) > 0',
  author: 'instr(lower(author), lower(?)) > 0',
}

export function articleScope(query: RssArticleQuery): { sql: string, params: SqlValue[] } {
  const clauses: string[] = []
  const params: SqlValue[] = []
  const bind = (value: SqlValue): string => {
    params.push(value)
    return `?${params.length + 1}`
  }
  if (query.feedId) clauses.push(`feed_id = ${bind(query.feedId.slice(0, 80))}`)
  const term = query.query?.trim().slice(0, 200) ?? ''
  if (term) {
    const field = query.field && ARTICLE_FIELDS[query.field] ? query.field : 'any'
    const expression = ARTICLE_FIELDS[field]
    // One clause and one bound parameter, reused at every `?` of the any-field expression.
    clauses.push(expression.replaceAll('?', bind(term)))
  }
  const author = query.author?.trim().slice(0, 120) ?? ''
  if (author) clauses.push(`instr(lower(author), lower(${bind(author)})) > 0`)
  if (typeof query.from === 'number' && Number.isFinite(query.from)) clauses.push(`published_ts >= ${bind(Math.trunc(query.from))}`)
  if (typeof query.to === 'number' && Number.isFinite(query.to)) clauses.push(`published_ts <= ${bind(Math.trunc(query.to))}`)
  clauses.push(`EXISTS (SELECT 1 FROM rss_feed feed WHERE feed.user_id = rss_article.user_id AND feed.id = rss_article.feed_id)`)
  clauses.push(`NOT EXISTS (SELECT 1 FROM rss_mark hidden WHERE hidden.user_id = rss_article.user_id AND hidden.kind = 'hidden' AND hidden.entry_id = rss_article.entry_id)`)
  if (query.mark === 'unread') {
    clauses.push(`NOT EXISTS (SELECT 1 FROM rss_mark read WHERE read.user_id = rss_article.user_id AND read.kind = 'read' AND read.entry_id = rss_article.entry_id)`)
    // A feed's read watermark marks everything at or before it read, the same rule the reader applies.
    clauses.push(`NOT EXISTS (SELECT 1 FROM rss_feed feed WHERE feed.user_id = rss_article.user_id AND feed.id = rss_article.feed_id AND feed.read_before > 0 AND rss_article.published_ts IS NOT NULL AND rss_article.published_ts <= feed.read_before)`)
  }
  else if (query.mark) {
    const kind = query.mark === 'starred' ? 'star' : 'later'
    clauses.push(`EXISTS (SELECT 1 FROM rss_mark mark WHERE mark.user_id = rss_article.user_id AND mark.kind = '${kind}' AND mark.entry_id = rss_article.entry_id)`)
  }
  return { sql: clauses.join(' AND '), params }
}

export async function queryServerRssArticles(db: D1Database, userId: string, query: RssArticleQuery = {}): Promise<RssArticlePage> {
  const scope = articleScope(query)
  const limit = Math.min(500, Math.max(1, Math.trunc(query.limit ?? 50)))
  const count = await db.prepare(`SELECT COUNT(*) AS total FROM rss_article WHERE user_id = ?1 AND ${scope.sql}`)
    .bind(userId, ...scope.params).first<{ total: number }>()
  const { results } = await db.prepare(
    `SELECT ${ARTICLE_COLUMNS} FROM rss_article WHERE user_id = ?1 AND ${scope.sql}
      ORDER BY published_ts DESC, fetched_at DESC, entry_id ASC LIMIT ${limit}`,
  ).bind(userId, ...scope.params).all<ArticleRow>()
  return {
    entries: results.map(articleFromRow).filter((entry): entry is RssEntry => entry !== null),
    total: Number(count?.total ?? 0),
  }
}

export async function searchServerRssArticles(db: D1Database, userId: string, query: string, feedId = '', limit = 50): Promise<RssEntry[]> {
  const page = await queryServerRssArticles(db, userId, { query, feedId, limit })
  return page.entries
}

export async function loadServerRssArticle(db: D1Database, userId: string, entryId: string): Promise<RssEntry | null> {
  const { results } = await db.prepare(
    `SELECT ${ARTICLE_COLUMNS} FROM rss_article
      WHERE user_id = ?1 AND entry_id = ?2
        AND EXISTS (SELECT 1 FROM rss_feed feed WHERE feed.user_id = rss_article.user_id AND feed.id = rss_article.feed_id)
        AND NOT EXISTS (SELECT 1 FROM rss_mark mark WHERE mark.user_id = rss_article.user_id AND mark.kind = 'hidden' AND mark.entry_id = rss_article.entry_id)
      LIMIT 1`,
  ).bind(userId, entryId.slice(0, 80)).all<ArticleRow>()
  return results[0] ? articleFromRow(results[0]) : null
}

export async function loadServerRssArticleCounts(db: D1Database, userId: string): Promise<Map<string, number>> {
  const { results } = await db.prepare(
    `SELECT a.feed_id, COUNT(*) AS unread
       FROM rss_article a
      WHERE a.user_id = ?1
        AND NOT EXISTS (SELECT 1 FROM rss_mark m WHERE m.user_id = a.user_id AND m.kind = 'read' AND m.entry_id = a.entry_id)
        AND NOT EXISTS (SELECT 1 FROM rss_mark m WHERE m.user_id = a.user_id AND m.kind = 'hidden' AND m.entry_id = a.entry_id)
      GROUP BY a.feed_id`,
  ).bind(userId).all<{ feed_id: string, unread: number }>()
  return new Map(results.map(row => [row.feed_id, Number(row.unread)]))
}
