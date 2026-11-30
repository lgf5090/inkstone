import { slugifyBlogTitle } from '@shared/blog/frontmatter'
import { BLOG_RENDERER_VERSION } from '@shared/blog/renderer'
import { rescheduledBlogPostStatus } from '@shared/blog/state'
import { blogBatches } from '@shared/blog/limits'
import { hashPassword } from '../lib/password'
import { BlogError } from './errors'
import { BLOG_POST_COLUMNS, type BlogPostWithNames, type BlogPostWithNote } from './public-store'
import { findPostById } from './post-read-store'
import { uniqueBlogSlug } from './store'

export interface AdminPostQuery {
  status?: string
  q?: string
  categoryId?: string
  tagId?: string
  seriesId?: string
  /** Inclusive bounds on the post's own date: publication when it has one, the last update otherwise. */
  fromMs?: number
  toMs?: number
  page?: number
  limit?: number
  sort?: string
}

export async function listAdminPosts(
  db: D1Database,
  userId: string,
  options: AdminPostQuery = {},
): Promise<{ rows: BlogPostWithNames[]; total: number }> {
  const safeLimit = Math.min(Math.max(options.limit ?? 20, 1), 100)
  const page = Math.max(options.page ?? 1, 1)
  const offset = (page - 1) * safeLimit
  const where = ['p.user_id = ?1']
  const binds: unknown[] = [userId]
  const bind = (value: unknown) => {
    binds.push(value)
    return `?${binds.length}`
  }
  const status = options.status ?? 'all'
  if (status === 'trash') {
    where.push('p.deleted_at IS NOT NULL')
  } else {
    where.push('p.deleted_at IS NULL')
    if (status === 'published') {
      where.push("p.status = 'published'")
      where.push('(p.published_at IS NULL OR p.published_at <= ?)')
      binds.push(Date.now())
    } else if (status === 'scheduled') {
      where.push("(p.status = 'scheduled' OR (p.status = 'published' AND p.published_at > ?))")
      binds.push(Date.now())
    } else if (status === 'draft') {
      where.push("p.status IN ('draft','pending_snapshot','withdrawn')")
    } else if (status === 'pending') {
      where.push("p.status = 'pending_snapshot'")
    }
  }
  const q = options.q?.trim().slice(0, 200)
  if (q) {
    const like = `%${q.replace(/[%_]/g, '')}%`
    const placeholder = bind(like)
    where.push(`(p.title LIKE ${placeholder} OR p.slug LIKE ${placeholder})`)
  }
  if (options.categoryId) where.push(`p.category_id = ${bind(options.categoryId)}`)
  if (options.seriesId) where.push(`p.series_id = ${bind(options.seriesId)}`)
  if (options.fromMs !== undefined) where.push(`COALESCE(p.published_at, p.updated_at) >= ${bind(options.fromMs)}`)
  if (options.toMs !== undefined) where.push(`COALESCE(p.published_at, p.updated_at) <= ${bind(options.toMs)}`)
  if (options.tagId) {
    where.push(`EXISTS (SELECT 1 FROM blog_post_tags pt WHERE pt.user_id = p.user_id AND pt.post_id = p.id AND pt.tag_id = ${bind(options.tagId)})`)
  }
  const order = options.sort === 'title'
    ? 'p.title COLLATE NOCASE ASC, p.id DESC'
    : options.sort === 'published'
      ? 'COALESCE(p.published_at, p.created_at) DESC, p.id DESC'
      : options.sort === 'created'
        ? 'p.created_at DESC, p.id DESC'
        : 'p.updated_at DESC, p.id DESC'
  const whereSql = where.join(' AND ')
  const [rows, total] = await Promise.all([
    db
      .prepare(
        `SELECT ${BLOG_POST_COLUMNS} FROM blog_posts p
         LEFT JOIN blog_categories c ON c.id = p.category_id AND c.user_id = p.user_id
         LEFT JOIN blog_series s ON s.id = p.series_id AND s.user_id = p.user_id
         WHERE ${whereSql}
         ORDER BY ${order}
         LIMIT ? OFFSET ?`,
      )
      .bind(...binds, safeLimit, offset)
      .all<BlogPostWithNames>(),
    db
      .prepare(`SELECT COUNT(*) AS total FROM blog_posts p WHERE ${whereSql}`)
      .bind(...binds)
      .first<{ total: number }>(),
  ])
  return { rows: rows.results, total: total?.total ?? 0 }
}

export async function blogAdminOverview(
  db: D1Database,
  userId: string,
): Promise<{
  posts: number
  published: number
  drafts: number
  pending: number
  scheduled: number
  trash: number
  stale: number
  views: number
  moments: number
  albums: number
  commentsPending: number
  commentsApproved: number
  commentsSpam: number
}> {
  const now = Date.now()
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND deleted_at IS NULL) AS posts,
         (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND status = 'published' AND deleted_at IS NULL
            AND (published_at IS NULL OR published_at <= ?2)) AS published,
         (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND status IN ('draft','withdrawn') AND deleted_at IS NULL) AS drafts,
         (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND status = 'pending_snapshot' AND deleted_at IS NULL) AS pending,
         (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND deleted_at IS NOT NULL) AS trash,
         (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND deleted_at IS NULL
            AND (status = 'scheduled' OR (status = 'published' AND published_at > ?2))) AS scheduled,
         (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND status = 'published' AND deleted_at IS NULL
            AND (render_status = 'stale' OR renderer_version <> ?3)) AS stale,
         (SELECT COALESCE(SUM(view_count), 0) FROM blog_posts WHERE user_id = ?1
            AND deleted_at IS NULL AND status IN ('published','scheduled')) AS views,
         (SELECT COUNT(*) FROM blog_moments WHERE user_id = ?1 AND deleted_at IS NULL) AS moments,
         (SELECT COUNT(*) FROM blog_albums WHERE user_id = ?1) AS albums,
         (SELECT COUNT(*) FROM blog_comments WHERE user_id = ?1 AND status = 'pending' AND deleted_at IS NULL) AS commentsPending,
         (SELECT COUNT(*) FROM blog_comments WHERE user_id = ?1 AND status = 'approved' AND deleted_at IS NULL) AS commentsApproved,
         (SELECT COUNT(*) FROM blog_comments WHERE user_id = ?1 AND status = 'spam' AND deleted_at IS NULL) AS commentsSpam`,
    )
    .bind(userId, now, BLOG_RENDERER_VERSION)
    .first<{
      posts: number
      published: number
      drafts: number
      pending: number
      scheduled: number
      trash: number
      stale: number
      views: number
      moments: number
      albums: number
      commentsPending: number
      commentsApproved: number
      commentsSpam: number
    }>()
  return row ?? {
    posts: 0, published: 0, drafts: 0, pending: 0, scheduled: 0, trash: 0, stale: 0, views: 0,
    moments: 0, albums: 0, commentsPending: 0, commentsApproved: 0, commentsSpam: 0,
  }
}

export async function listCalendarPosts(
  db: D1Database,
  userId: string,
  from: number,
  to: number,
): Promise<BlogPostWithNames[]> {
  const { results } = await db
    .prepare(
      `SELECT ${BLOG_POST_COLUMNS} FROM blog_posts p
       LEFT JOIN blog_categories c ON c.id = p.category_id AND c.user_id = p.user_id
       LEFT JOIN blog_series s ON s.id = p.series_id AND s.user_id = p.user_id
       WHERE p.user_id = ?1 AND p.deleted_at IS NULL
         AND ((p.published_at IS NOT NULL AND p.published_at BETWEEN ?2 AND ?3)
           OR (p.published_at IS NULL AND p.updated_at BETWEEN ?2 AND ?3))
       ORDER BY COALESCE(p.published_at, p.updated_at) ASC, p.id ASC
       LIMIT 500`,
    )
    .bind(userId, from, to)
    .all<BlogPostWithNames>()
  return results
}

export async function blogDashboard(
  db: D1Database,
  userId: string,
): Promise<{
  overview: Awaited<ReturnType<typeof blogAdminOverview>>
  recentPosts: { id: string; noteId: string; title: string; status: string; updatedAt: number }[]
  recentComments: { id: string; postTitle: string | null; authorName: string; content: string; status: string; createdAt: number }[]
  viewsByDay: { day: string; views: number; visitors: number }[]
  storageBytes: number
  scheduled: number
  draftCount: number
}> {
  const [overview, recentPosts, recentComments, views, storage] = await Promise.all([
    blogAdminOverview(db, userId),
    db.prepare(
      `SELECT id, note_id, title, status, updated_at FROM blog_posts
       WHERE user_id = ?1 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 8`,
    ).bind(userId).all<{ id: string; note_id: string; title: string; status: string; updated_at: number }>(),
    db.prepare(
      `SELECT c.id, p.title AS post_title, c.author_name, c.content, c.status, c.created_at
       FROM blog_comments c LEFT JOIN blog_posts p ON p.id = c.post_id AND p.user_id = c.user_id
       WHERE c.user_id = ?1 AND c.deleted_at IS NULL ORDER BY c.created_at DESC LIMIT 6`,
    ).bind(userId).all<{ id: string; post_title: string | null; author_name: string; content: string; status: string; created_at: number }>(),
    db.prepare(
      `SELECT day, views, visitors FROM blog_visit_daily WHERE user_id = ?1 ORDER BY day DESC LIMIT 30`,
    ).bind(userId).all<{ day: string; views: number; visitors: number }>(),
    db.prepare(
      `SELECT COALESCE(SUM(size), 0) AS bytes FROM blog_assets WHERE user_id = ?1`,
    ).bind(userId).first<{ bytes: number }>(),
  ])
  return {
    overview,
    recentPosts: recentPosts.results.map((row) => ({
      id: row.id, noteId: row.note_id, title: row.title, status: row.status, updatedAt: row.updated_at,
    })),
    recentComments: recentComments.results.map((row) => ({
      id: row.id, postTitle: row.post_title, authorName: row.author_name,
      content: row.content, status: row.status, createdAt: row.created_at,
    })),
    viewsByDay: views.results.reverse(),
    storageBytes: storage?.bytes ?? 0,
    scheduled: overview.scheduled,
    draftCount: overview.drafts,
  }
}

export async function blogHealth(
  db: D1Database,
  bucket: R2Bucket | undefined,
  userId: string,
): Promise<import('@shared/blog/model').BlogHealth> {
  const now = Date.now()
  const row = await db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND status = 'published' AND deleted_at IS NULL) AS published,
       (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND deleted_at IS NULL
          AND (status = 'scheduled' OR (status = 'published' AND published_at > ?2))) AS scheduled,
       (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND deleted_at IS NULL
          AND (render_status = 'stale' OR renderer_version <> ?3)) AS stale,
       (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND render_status = 'missing' AND deleted_at IS NULL
          AND status IN ('published','scheduled','pending_snapshot')) AS missing,
       (SELECT COUNT(*) FROM blog_posts WHERE user_id = ?1 AND render_status = 'failed' AND deleted_at IS NULL
          AND status IN ('published','scheduled','pending_snapshot')) AS failed,
       (SELECT COALESCE(SUM(size), 0) FROM blog_assets WHERE user_id = ?1) AS storage_bytes,
       (SELECT MAX(published_at) FROM blog_posts WHERE user_id = ?1 AND status = 'published') AS last_published`,
  ).bind(userId, now, BLOG_RENDERER_VERSION).first<{
    published: number; scheduled: number; stale: number; missing: number; failed: number;
    storage_bytes: number; last_published: number | null;
  }>()
  let storage = false
  if (bucket) {
    try {
      await bucket.head('blog/.healthcheck')
      storage = true
    } catch {
      storage = false
    }
  }
  return {
    database: true,
    storage,
    published: row?.published ?? 0,
    scheduled: row?.scheduled ?? 0,
    stale: row?.stale ?? 0,
    missing: row?.missing ?? 0,
    failed: row?.failed ?? 0,
    storageBytes: row?.storage_bytes ?? 0,
    lastPublishedAt: row?.last_published ?? null,
    checkedAt: now,
  }
}

export interface AdminPostMetaPatch {
  slug?: string
  excerpt?: string
  description?: string
  coverAssetId?: string | null
  categoryId?: string | null
  seriesId?: string | null
  seriesOrder?: number | null
  pinned?: boolean
  commentsEnabled?: boolean
  language?: string
  license?: string
  alias?: string
  permalink?: string
  hideHomeContent?: boolean
  password?: string
  passwordHint?: string
  clearPassword?: boolean
  publishedAt?: number | null
}

export async function updateAdminPostMeta(
  db: D1Database,
  userId: string,
  postId: string,
  patch: AdminPostMetaPatch,
  now = Date.now(),
): Promise<BlogPostWithNote> {
  const existing = await findPostById(db, userId, postId)
  if (!existing) throw new BlogError('blog_post_missing')
  const sets: string[] = []
  const binds: unknown[] = []
  const set = (column: string, value: unknown) => {
    binds.push(value)
    sets.push(`${column} = ?${binds.length + 2}`)
  }
  if (patch.slug !== undefined) {
    const base = slugifyBlogTitle(patch.slug || existing.title)
    const taken = await db.prepare(`SELECT id FROM blog_posts WHERE user_id = ?1 AND slug = ?2 AND id <> ?3`)
      .bind(userId, base, postId).first<{ id: string }>()
    set('slug', taken ? await uniqueBlogSlug(db, userId, base, postId) : base)
  }
  if (patch.excerpt !== undefined) set('excerpt', patch.excerpt.slice(0, 2_000))
  if (patch.description !== undefined) set('description', patch.description.slice(0, 2_000))
  if (patch.coverAssetId !== undefined) {
    if (patch.coverAssetId) {
      const asset = await db.prepare(`SELECT id FROM blog_assets WHERE user_id = ?1 AND id = ?2`).bind(userId, patch.coverAssetId).first<{ id: string }>()
      if (!asset) throw new BlogError('media_missing')
    }
    set('cover_asset_id', patch.coverAssetId || null)
  }
  if (patch.categoryId !== undefined) {
    if (patch.categoryId) {
      const row = await db.prepare(`SELECT id FROM blog_categories WHERE user_id = ?1 AND id = ?2`).bind(userId, patch.categoryId).first<{ id: string }>()
      if (!row) throw new BlogError('taxonomy_item_missing')
    }
    set('category_id', patch.categoryId || null)
  }
  if (patch.seriesId !== undefined) {
    if (patch.seriesId) {
      const row = await db.prepare(`SELECT id FROM blog_series WHERE user_id = ?1 AND id = ?2`).bind(userId, patch.seriesId).first<{ id: string }>()
      if (!row) throw new BlogError('taxonomy_item_missing')
    }
    set('series_id', patch.seriesId || null)
  }
  if (patch.seriesOrder !== undefined) set('series_order', patch.seriesOrder ?? null)
  if (patch.pinned !== undefined) set('pinned', patch.pinned ? 1 : 0)
  if (patch.commentsEnabled !== undefined) set('comments_enabled', patch.commentsEnabled ? 1 : 0)
  if (patch.language !== undefined) set('language', patch.language.slice(0, 20))
  if (patch.license !== undefined) set('license', patch.license.slice(0, 500))
  if (patch.alias !== undefined) {
    const alias = patch.alias.trim().replace(/^\/+|\/+$/g, '').slice(0, 200)
    if (alias) {
      const conflict = await db
        .prepare(`SELECT id FROM blog_posts WHERE user_id = ?1 AND id <> ?2 AND deleted_at IS NULL AND trim(alias, '/') = ?3 LIMIT 1`)
        .bind(userId, postId, alias)
        .first<{ id: string }>()
      if (conflict) throw new BlogError('blog_alias_conflict')
    }
    set('alias', alias)
  }
  if (patch.permalink !== undefined) set('permalink', patch.permalink.slice(0, 300))
  if (patch.hideHomeContent !== undefined) set('hide_home_content', patch.hideHomeContent ? 1 : 0)
  if (patch.clearPassword === true) {
    sets.push('encrypted = 0')
    set('password_hash', null)
  }
  if (patch.password !== undefined && patch.password.trim()) {
    set('encrypted', 1)
    set('password_hash', await hashPassword(patch.password.trim()))
  }
  if (patch.passwordHint !== undefined) set('password_hint', patch.passwordHint.slice(0, 200))
  if (patch.publishedAt !== undefined) {
    if (patch.publishedAt === null && (existing.status === 'published' || existing.status === 'scheduled')) {
      throw new BlogError('blog_published_at_required')
    }
    set('published_at', patch.publishedAt)
    set('status', rescheduledBlogPostStatus(existing.status, patch.publishedAt, now, existing.render_status === 'ready'))
  }
  if (sets.length > 0) {
    await db.prepare(
      `UPDATE blog_posts SET ${sets.join(', ')}, updated_at = ?2 WHERE user_id = ?1 AND id = ?${binds.length + 3}`,
    ).bind(userId, now, ...binds, postId).run()
  }
  const updated = await findPostById(db, userId, postId)
  if (updated && updated.slug !== existing.slug) {
    await db.prepare(
      `INSERT INTO blog_redirects (user_id, from_slug, to_slug, status, created_at)
       VALUES (?1, ?2, ?3, 301, ?4)
       ON CONFLICT(user_id, from_slug) DO UPDATE SET to_slug = excluded.to_slug, status = excluded.status`,
    ).bind(userId, `/posts/${existing.slug}`, `/posts/${updated.slug}`, now).run()
  }
  if (!updated) throw new BlogError('blog_post_missing')
  return updated
}

export async function bulkAdminPosts(
  db: D1Database,
  userId: string,
  noteIds: string[],
  action: 'unpublish' | 'trash' | 'restore' | 'pin' | 'unpin',
  now = Date.now(),
): Promise<number> {
  const ids = [...new Set(noteIds)]
  if (ids.length === 0) return 0
  const sets = action === 'unpublish'
    ? "status = 'withdrawn', updated_at = ?2"
    : action === 'trash'
      ? 'deleted_at = ?2, status = \'withdrawn\', updated_at = ?2'
      : action === 'restore'
        ? 'deleted_at = NULL, status = \'draft\', updated_at = ?2'
        : action === 'pin'
          ? 'pinned = 1, updated_at = ?2'
          : 'pinned = 0, updated_at = ?2'
  const restoreGuard = action === 'restore' ? ' AND deleted_at IS NOT NULL' : ''
  let changed = 0
  for (const batch of blogBatches(ids, 98)) {
    const placeholders = batch.map((_, index) => `?${index + 3}`).join(', ')
    const result = await db.prepare(
      `UPDATE blog_posts SET ${sets} WHERE user_id = ?1 AND note_id IN (${placeholders})${restoreGuard}`,
    ).bind(userId, now, ...batch).run()
    changed += result.meta.changes ?? 0
    if (action === 'unpublish' || action === 'trash' || action === 'restore') {
      const searchPlaceholders = batch.map((_, index) => `?${index + 2}`).join(', ')
      await db.prepare(
        `DELETE FROM blog_post_search WHERE user_id = ?1
         AND post_id IN (SELECT id FROM blog_posts WHERE user_id = ?1 AND note_id IN (${searchPlaceholders}))`,
      ).bind(userId, ...batch).run()
    }
  }
  return changed
}

/**
 * Removes trashed posts for good, with everything the row pinned while it existed.
 *
 * `blog_post_assets` is what the media library reads to decide whether a file is still used, so a
 * deleted post that keeps its rows makes its images impossible to delete. The render snapshot lives in
 * R2 under `render_key`; removing the post without it would leave an unreachable object for the life
 * of the bucket. Cleanup is best-effort after the rows are gone: a storage failure must be logged, not
 * turned into a delete that pretends it did not happen.
 */
export async function purgeAdminPosts(
  db: D1Database,
  bucket: R2Bucket | undefined,
  userId: string,
  noteIds: string[],
): Promise<number> {
  const ids = [...new Set(noteIds)].filter(Boolean)
  if (ids.length === 0) return 0
  const renderKeys: string[] = []
  let purged = 0
  for (const noteBatch of blogBatches(ids)) {
    const placeholders = noteBatch.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await db
      .prepare(
        `SELECT id, render_key FROM blog_posts
         WHERE user_id = ?1 AND deleted_at IS NOT NULL AND note_id IN (${placeholders})`,
      )
      .bind(userId, ...noteBatch)
      .all<{ id: string; render_key: string | null }>()
    purged += results.length
    renderKeys.push(...results.flatMap((row) => row.render_key ? [row.render_key] : []))
    for (const postBatch of blogBatches(results.map((row) => row.id))) {
      const postPlaceholders = postBatch.map((_, index) => `?${index + 2}`).join(', ')
      const revisions = await db.prepare(
        `SELECT render_key FROM blog_post_revisions WHERE user_id = ?1 AND post_id IN (${postPlaceholders})`,
      ).bind(userId, ...postBatch).all<{ render_key: string }>()
      renderKeys.push(...revisions.results.map((row) => row.render_key))
      await db.batch([
        db.prepare(`DELETE FROM blog_post_assets WHERE user_id = ?1 AND post_id IN (${postPlaceholders})`).bind(userId, ...postBatch),
        db.prepare(`DELETE FROM blog_post_tags WHERE user_id = ?1 AND post_id IN (${postPlaceholders})`).bind(userId, ...postBatch),
        db.prepare(`DELETE FROM blog_comments WHERE user_id = ?1 AND post_id IN (${postPlaceholders})`).bind(userId, ...postBatch),
        db.prepare(`DELETE FROM blog_post_likes WHERE user_id = ?1 AND post_id IN (${postPlaceholders})`).bind(userId, ...postBatch),
        db.prepare(`DELETE FROM blog_post_favorites WHERE user_id = ?1 AND post_id IN (${postPlaceholders})`).bind(userId, ...postBatch),
        db.prepare(`DELETE FROM blog_preview_tokens WHERE user_id = ?1 AND post_id IN (${postPlaceholders})`).bind(userId, ...postBatch),
        db.prepare(`DELETE FROM blog_post_revisions WHERE user_id = ?1 AND post_id IN (${postPlaceholders})`).bind(userId, ...postBatch),
        db.prepare(`DELETE FROM blog_post_search WHERE user_id = ?1 AND post_id IN (${postPlaceholders})`).bind(userId, ...postBatch),
        db.prepare(`DELETE FROM blog_posts WHERE user_id = ?1 AND id IN (${postPlaceholders})`).bind(userId, ...postBatch),
      ])
    }
  }
  if (bucket) {
    const settled = await Promise.allSettled(renderKeys.map((key) => bucket.delete(key)))
    for (const failure of settled) {
      if (failure.status === 'rejected') {
        console.warn('[inkstone] blog render snapshot could not be removed', failure.reason)
      }
    }
  }
  return purged
}

export async function listPostsNeedingRender(
  db: D1Database,
  userId: string,
): Promise<{ noteId: string; title: string; renderStatus: string }[]> {
  const { results } = await db.prepare(
    `SELECT note_id, title, render_status FROM blog_posts
     WHERE user_id = ?1 AND deleted_at IS NULL
       AND (render_status IN ('stale','missing','failed') OR renderer_version <> ?2)
       AND status IN ('published','scheduled','pending_snapshot')
     ORDER BY updated_at DESC LIMIT 100`,
  ).bind(userId, BLOG_RENDERER_VERSION).all<{ note_id: string; title: string; render_status: string }>()
  return results.map((row) => ({ noteId: row.note_id, title: row.title, renderStatus: row.render_status }))
}
