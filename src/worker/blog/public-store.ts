import type { BlogPostRow, BlogPostSummary, BlogSitePublic } from '@shared/blog/model'
import { archiveBucket, BLOG_DEFAULT_TIME_ZONE, zonedYearRange } from '@shared/blog/time'
import { blogBatches } from '@shared/blog/limits'
import { BLOG_PUBLIC_POST_SQL } from './visibility'

export const BLOG_POST_COLUMNS = `p.id, p.user_id, p.note_id, p.slug, p.title, p.excerpt, p.description,
  p.cover_asset_id, p.category_id, p.series_id, p.series_order, p.status, p.pinned,
  p.comments_enabled, p.language, p.license, p.encrypted, p.password_hash, p.password_hint,
  p.hide_home_content, p.alias, p.permalink, p.word_count, p.reading_minutes, p.view_count,
  p.content_hash, p.render_key, p.render_hash, p.renderer_version, p.render_status,
  p.render_generated_at, p.published_at, p.created_at, p.updated_at, p.deleted_at,
  c.name AS category_name, s.title AS series_title`

export interface BlogPostWithNames extends BlogPostRow {
  category_name: string | null
  series_title: string | null
}

export interface BlogPostWithNote extends BlogPostWithNames {
  content: string | null
  note_deleted_at: number | null
}

export async function blogCounts(db: D1Database, userId: string): Promise<BlogSitePublic['counts']> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1
            AND status IN ('published','scheduled') AND deleted_at IS NULL
            AND encrypted = 0
            AND published_at IS NOT NULL AND published_at <= (strftime('%s','now') * 1000)) AS posts,
         (SELECT COUNT(*) FROM blog_categories WHERE user_id = ?1) AS categories,
         (SELECT COUNT(*) FROM blog_tags WHERE user_id = ?1) AS tags,
         (SELECT COUNT(*) FROM blog_series WHERE user_id = ?1) AS series,
         (SELECT COALESCE(SUM(view_count), 0) FROM blog_posts WHERE user_id = ?1
            AND status IN ('published','scheduled') AND deleted_at IS NULL
            AND published_at IS NOT NULL AND published_at <= (strftime('%s','now') * 1000)) AS views`,
    )
    .bind(userId)
    .first<{ posts: number; categories: number; tags: number; series: number; views: number }>()
  return {
    posts: row?.posts ?? 0,
    categories: row?.categories ?? 0,
    tags: row?.tags ?? 0,
    series: row?.series ?? 0,
    views: row?.views ?? 0,
  }
}

export interface PublicPostQuery {
  page?: number
  limit?: number
  category?: string
  tag?: string
  series?: string
  q?: string
  year?: number
  /** The zone the `year` filter means; defaults to UTC when the caller has no site setting. */
  timeZone?: string
  pinned?: boolean
  excludeEncrypted?: boolean
  /**
   * Every matching row, without a page window. The public `/feeds` projection feeds the sitemap and
   * the llms files as well as RSS, so a page cap there silently drops older slugs from discovery.
   */
  unpaged?: boolean
  /** A listing's own order; the default keeps pinned articles first, as the home page always has. */
  sort?: 'latest' | 'oldest' | 'title'
}

export async function listPublishedPostsFiltered(
  db: D1Database,
  userId: string,
  query: PublicPostQuery = {},
): Promise<{ rows: BlogPostWithNames[]; total: number }> {
  const safeLimit = Math.min(Math.max(query.limit ?? 10, 1), 100)
  const offset = (Math.max(query.page ?? 1, 1) - 1) * safeLimit
  const where = [
    'p.user_id = ?',
    BLOG_PUBLIC_POST_SQL,
    'p.published_at <= ?',
  ]
  const binds: unknown[] = [userId, Date.now()]
  if (query.category) {
    where.push('c.slug = ?')
    binds.push(query.category)
  }
  if (query.series) {
    where.push('s.slug = ?')
    binds.push(query.series)
  }
  if (query.tag) {
    where.push('EXISTS (SELECT 1 FROM blog_post_tags pt JOIN blog_tags bt ON bt.id = pt.tag_id AND bt.user_id = pt.user_id WHERE pt.user_id = p.user_id AND pt.post_id = p.id AND bt.slug = ?)')
    binds.push(query.tag)
  }
  const needle = query.q?.trim().slice(0, 200)
  if (needle) {
    const escaped = needle.replace(/[\\%_]/g, '\\$&')
    where.push("(p.title LIKE ? ESCAPE '\\' OR p.excerpt LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\')")
    binds.push(`%${escaped}%`, `%${escaped}%`, `%${escaped}%`)
  }
  if (query.year) {
    // The archive shows a year on the site's calendar, so the filter has to use the same boundary:
    // an instant in the last hours of 31 December UTC can already belong to the next year locally.
    const range = zonedYearRange(query.year, query.timeZone ?? BLOG_DEFAULT_TIME_ZONE)
    where.push('p.published_at >= ? AND p.published_at < ?')
    binds.push(range.start, range.end)
  }
  if (query.pinned) where.push('p.pinned = 1')
  if (query.excludeEncrypted) where.push('p.encrypted = 0')
  const joins = `LEFT JOIN blog_categories c ON c.id = p.category_id AND c.user_id = p.user_id
    LEFT JOIN blog_series s ON s.id = p.series_id AND s.user_id = p.user_id`
  const whereSql = where.join(' AND ')
  const order = query.sort === 'oldest'
    ? 'COALESCE(p.published_at, p.created_at) ASC, p.id ASC'
    : query.sort === 'title'
      ? 'p.title COLLATE NOCASE ASC, p.id DESC'
      : query.sort === 'latest'
        ? 'COALESCE(p.published_at, p.created_at) DESC, p.id DESC'
        : 'p.pinned DESC, COALESCE(p.published_at, p.created_at) DESC, p.id DESC'
  if (query.unpaged) {
    const { results } = await db
      .prepare(
        `SELECT ${BLOG_POST_COLUMNS} FROM blog_posts p
         ${joins}
         WHERE ${whereSql}
         ORDER BY ${order}`,
      )
      .bind(...binds)
      .all<BlogPostWithNames>()
    return { rows: results, total: results.length }
  }
  const [rows, count] = await Promise.all([
    db
      .prepare(
        `SELECT ${BLOG_POST_COLUMNS} FROM blog_posts p
         ${joins}
         WHERE ${whereSql}
         ORDER BY ${order}
         LIMIT ? OFFSET ?`,
      )
      .bind(...binds, safeLimit, offset)
      .all<BlogPostWithNames>(),
    db
      .prepare(`SELECT COUNT(*) AS total FROM blog_posts p ${joins} WHERE ${whereSql}`)
      .bind(...binds)
      .first<{ total: number }>(),
  ])
  return { rows: rows.results, total: count?.total ?? 0 }
}

/**
 * Groups the public archive by the site's calendar year and month.
 *
 * SQLite's `strftime` has no IANA zone, so a UTC `GROUP BY` would file a post published late on
 * 31 December UTC under the previous year for a site in Asia/Shanghai. The rows are therefore bucketed
 * in JavaScript through the shared zone conversion; only the published timestamp leaves D1.
 */
export async function blogArchive(
  db: D1Database,
  userId: string,
  timeZone: string = BLOG_DEFAULT_TIME_ZONE,
): Promise<{ year: string; count: number; months: { month: string; count: number }[] }[]> {
  const { results } = await db
    .prepare(
      `SELECT p.published_at AS publishedAt
       FROM blog_posts p
       WHERE p.user_id = ? AND p.status IN ('published','scheduled') AND p.deleted_at IS NULL
         AND p.encrypted = 0
         AND p.published_at IS NOT NULL AND p.published_at <= ?`,
    )
    .bind(userId, Date.now())
    .all<{ publishedAt: number }>()
  const years = new Map<string, { year: string; count: number; months: Map<string, number> }>()
  for (const row of results) {
    const bucket = archiveBucket(row.publishedAt, timeZone)
    const entry = years.get(bucket.year) ?? { year: bucket.year, count: 0, months: new Map() }
    entry.count += 1
    entry.months.set(bucket.month, (entry.months.get(bucket.month) ?? 0) + 1)
    years.set(bucket.year, entry)
  }
  return [...years.values()]
    .sort((left, right) => right.year.localeCompare(left.year))
    .map((entry) => ({
      year: entry.year,
      count: entry.count,
      months: [...entry.months.entries()]
        .sort((left, right) => right[0].localeCompare(left[0]))
        .map(([month, count]) => ({ month, count })),
    }))
}

export async function findAdjacentPosts(
  db: D1Database,
  userId: string,
  current: Pick<BlogPostRow, 'id' | 'published_at'>,
): Promise<{ previous: BlogPostWithNames | null; next: BlogPostWithNames | null }> {
  const now = Date.now()
  const base = `SELECT ${BLOG_POST_COLUMNS} FROM blog_posts p
    LEFT JOIN blog_categories c ON c.id = p.category_id AND c.user_id = p.user_id
    LEFT JOIN blog_series s ON s.id = p.series_id AND s.user_id = p.user_id
    WHERE p.user_id = ? AND ${BLOG_PUBLIC_POST_SQL}
      AND p.encrypted = 0
      AND p.published_at IS NOT NULL AND p.published_at <= ?`
  const [previous, next] = await Promise.all([
    db.prepare(`${base} AND (p.published_at < ? OR (p.published_at = ? AND p.id < ?))
      ORDER BY p.published_at DESC, p.id DESC LIMIT 1`)
      .bind(userId, now, current.published_at, current.published_at, current.id)
      .first<BlogPostWithNames>(),
    db.prepare(`${base} AND (p.published_at > ? OR (p.published_at = ? AND p.id > ?))
      ORDER BY p.published_at ASC, p.id ASC LIMIT 1`)
      .bind(userId, now, current.published_at, current.published_at, current.id)
      .first<BlogPostWithNames>(),
  ])
  return { previous: previous ?? null, next: next ?? null }
}

export async function searchPublishedPosts(
  db: D1Database,
  userId: string,
  rawQuery: string,
  page = 1,
  limit = 10,
): Promise<{ rows: BlogPostWithNames[]; total: number; engine: 'fts' | 'like' }> {
  const safeLimit = Math.min(Math.max(limit, 1), 50)
  const offset = (Math.max(page, 1) - 1) * safeLimit
  const tokens = rawQuery.trim().split(/\s+/).filter(Boolean).slice(0, 8)
  if (tokens.length === 0) return { rows: [], total: 0, engine: 'fts' }
  const match = tokens.map((token) => `"${token.replace(/"/g, ' ')}"`).join(' AND ')
  const joins = `LEFT JOIN blog_categories c ON c.id = p.category_id AND c.user_id = p.user_id
    LEFT JOIN blog_series s ON s.id = p.series_id AND s.user_id = p.user_id`
  const where = `blog_post_search.user_id = ? AND blog_post_search MATCH ?
    AND ${BLOG_PUBLIC_POST_SQL}
    AND p.encrypted = 0
    AND p.published_at <= ?`
  const [rows, count] = await Promise.all([
    db.prepare(`SELECT ${BLOG_POST_COLUMNS} FROM blog_post_search
      JOIN blog_posts p ON p.id = blog_post_search.post_id AND p.user_id = blog_post_search.user_id
      ${joins}
      WHERE ${where}
      ORDER BY rank LIMIT ? OFFSET ?`)
      .bind(userId, match, Date.now(), safeLimit, offset)
      .all<BlogPostWithNames>(),
    db.prepare(`SELECT COUNT(*) AS total FROM blog_post_search
      JOIN blog_posts p ON p.id = blog_post_search.post_id AND p.user_id = blog_post_search.user_id
      WHERE ${where}`)
      .bind(userId, match, Date.now())
      .first<{ total: number }>(),
  ])
  return { rows: rows.results, total: count?.total ?? 0, engine: 'fts' }
}

export async function findPublishedPost(
  db: D1Database,
  userId: string,
  slug: string,
): Promise<BlogPostWithNote | null> {
  const row = await db
    .prepare(
      `SELECT ${BLOG_POST_COLUMNS}, n.content, n.deleted_at AS note_deleted_at
       FROM blog_posts p
       LEFT JOIN notes n ON n.id = p.note_id AND n.user_id = p.user_id
       LEFT JOIN blog_categories c ON c.id = p.category_id AND c.user_id = p.user_id
       LEFT JOIN blog_series s ON s.id = p.series_id AND s.user_id = p.user_id
       WHERE p.user_id = ?1 AND p.slug = ?2 AND ${BLOG_PUBLIC_POST_SQL}
         AND p.published_at <= ?3`,
    )
    .bind(userId, slug, Date.now())
    .first<BlogPostWithNote>()
  return row ?? null
}

export async function findPublishedPostByPermalink(
  db: D1Database,
  userId: string,
  permalink: string,
): Promise<{ slug: string } | null> {
  const row = await db
    .prepare(
      `SELECT p.slug FROM blog_posts p
       WHERE p.user_id = ?1 AND p.permalink = ?2 AND ${BLOG_PUBLIC_POST_SQL}
         AND p.encrypted = 0
         AND p.published_at <= ?3
       LIMIT 1`,
    )
    .bind(userId, permalink, Date.now())
    .first<{ slug: string }>()
  return row ?? null
}

/**
 * Finds a published article by its public alias, which is a site-relative path stored without a
 * leading slash. Legacy rows may still carry a slash, so both spellings are compared. A protected
 * article has no public alias: resolving it would hand out the link the unlock page hides. When two
 * published articles still share an alias (possible before the admin conflict check existed), the
 * newest one wins deterministically and the collision is logged instead of silently guessing.
 */
export async function findPublishedPostByAlias(
  db: D1Database,
  userId: string,
  alias: string,
): Promise<{ slug: string; permalink: string } | null> {
  const normalized = alias.replace(/^\/+|\/+$/g, '')
  if (!normalized) return null
  const { results } = await db
    .prepare(
      `SELECT p.slug, p.permalink FROM blog_posts p
       WHERE p.user_id = ?1 AND p.encrypted = 0 AND ${BLOG_PUBLIC_POST_SQL}
         AND p.published_at <= ?2
         AND p.alias IN (?3, ?4)
       ORDER BY p.published_at DESC, p.id DESC
       LIMIT 2`,
    )
    .bind(userId, Date.now(), normalized, `/${normalized}`)
    .all<{ slug: string; permalink: string }>()
  if (results.length > 1) {
    console.warn('[inkstone] blog alias resolves to more than one published post', normalized)
  }
  return results[0] ?? null
}

export async function listPostTags(db: D1Database, userId: string, postIds: string[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>()
  for (const batch of blogBatches(postIds)) {
    const placeholders = batch.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await db
      .prepare(
        `SELECT pt.post_id, t.name FROM blog_post_tags pt
         JOIN blog_tags t ON t.id = pt.tag_id AND t.user_id = pt.user_id
         WHERE pt.user_id = ?1 AND pt.post_id IN (${placeholders})
         ORDER BY pt.position, t.name`,
      )
      .bind(userId, ...batch)
      .all<{ post_id: string; name: string }>()
    for (const row of results) {
      const list = result.get(row.post_id) ?? []
      list.push(row.name)
      result.set(row.post_id, list)
    }
  }
  return result
}

export function toBlogSummary(
  row: BlogPostWithNames,
  tags: string[],
  likeCount = 0,
): BlogPostSummary {
  const protectedPost = row.encrypted === 1
  return {
    id: row.id,
    slug: row.slug,
    permalink: row.permalink,
    title: row.title,
    // A locked article's excerpt and description come from the note body; a listing, feed or search
    // result must not hand a reader the first lines the unlock page is protecting.
    excerpt: protectedPost ? '' : row.excerpt,
    description: protectedPost ? '' : row.description,
    coverUrl: row.cover_asset_id ? `/api/blog/assets/${row.cover_asset_id}` : null,
    category: row.category_name,
    series: row.series_title,
    seriesOrder: row.series_order,
    tags,
    pinned: row.pinned === 1,
    language: row.language,
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
    wordCount: row.word_count,
    readingMinutes: row.reading_minutes,
    encrypted: row.encrypted === 1,
    hideHomeContent: row.hide_home_content === 1,
    likeCount: protectedPost ? 0 : Math.max(0, Math.trunc(likeCount)),
  }
}

