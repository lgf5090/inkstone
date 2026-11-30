import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson, requestClientIp } from '../lib/request'
import { verifyPassword } from '../lib/password'
import { blogSiteTimeZone } from '@shared/blog/settings'
import { blogDayKey } from '@shared/blog/time'
import type { BlogPostDetail } from '@shared/blog/model'
import { resolvePublicBlogMusic } from './music-library'
import { clearUnlockAttempts, guardUnlockAttempt, issueUnlockToken, unlockExpiry, unlockNotConfigured, unlockSecret, verifyUnlockToken } from './unlock'
import { getPublishedPage, listPublishedPages } from './pages'
import { readBlogPreview } from './preview'
import { BLOG_PUBLIC_POST_SQL } from './visibility'
import { blogAuthorPage } from './author'
import { recordBlogView } from './analytics-store'
import { loadBlogSettings } from './settings-store'
import { blogArchive, blogCounts, findAdjacentPosts, findPublishedPost, findPublishedPostByPermalink, listPostTags, listPublishedPostsFiltered, searchPublishedPosts, toBlogSummary } from './public-store'
import { readRenderSnapshot } from './render-snapshot'
import { likeCounts, oneLikeCount } from './engagement'
import { emptyPage, ownerId, pageQuery, publicSite, visitorOf } from './public-route-utils'

export const blogPublicContentRoutes = new Hono<AppBindings>()

blogPublicContentRoutes.get('/site', async (c) => {
  const userId = await ownerId(c)
  const [settings, counts] = await Promise.all([
    loadBlogSettings(c.env.DB, userId),
    blogCounts(c.env.DB, userId),
  ])
  return c.json(await resolvePublicBlogMusic(c.env, c.env.DB, userId, publicSite(settings, counts)), 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicContentRoutes.get('/posts', async (c) => {
  const userId = await ownerId(c)
  const { page, limit, pageValid } = pageQuery(c)
  if (!pageValid) {
    return c.json(emptyPage(limit), 200, {
      'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
    })
  }
  const year = Number(c.req.query('year'))
  const timeZone = Number.isFinite(year) && year > 0
    ? blogSiteTimeZone(await loadBlogSettings(c.env.DB, userId))
    : undefined
  const { rows, total } = await listPublishedPostsFiltered(c.env.DB, userId, {
    page,
    limit,
    category: c.req.query('category')?.trim().slice(0, 120) || undefined,
    tag: c.req.query('tag')?.trim().slice(0, 120) || undefined,
    series: c.req.query('series')?.trim().slice(0, 120) || undefined,
    q: c.req.query('q')?.trim().slice(0, 200) || undefined,
    year: Number.isFinite(year) && year > 0 ? Math.trunc(year) : undefined,
    timeZone,
    pinned: c.req.query('pinned') === 'true',
    excludeEncrypted: true,
  })
  const [tags, counts] = await Promise.all([
    listPostTags(c.env.DB, userId, rows.map((row) => row.id)),
    likeCounts(c.env.DB, userId, rows.map((row) => row.id)),
  ])
  return c.json({
    items: rows.map((row) => toBlogSummary(row, tags.get(row.id) ?? [], counts.get(row.id) ?? 0)),
    page,
    limit,
    total,
    nextCursor: null,
  }, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicContentRoutes.get('/authors/:slug', async (c) => {
  const userId = await ownerId(c)
  const { page, limit } = pageQuery(c)
  const requestedSort = c.req.query('sort')
  const sort = requestedSort === 'oldest' || requestedSort === 'title' ? requestedSort : 'latest'
  const result = await blogAuthorPage(c.env.DB, userId, c.req.param('slug'), { page, limit, sort })
  if (!result) throw ApiError.notFound('Author not found')
  return c.json(result, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicContentRoutes.get('/preview/:token', async (c) => {
  const detail = await readBlogPreview(c.env.DB, c.req.param('token'))
  if (!detail) throw ApiError.notFound('This preview link is invalid or has expired')
  return c.json(detail, 200, {
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
  })
})

blogPublicContentRoutes.get('/archive', async (c) => {
  const userId = await ownerId(c)
  const settings = await loadBlogSettings(c.env.DB, userId)
  return c.json({ years: await blogArchive(c.env.DB, userId, blogSiteTimeZone(settings)) }, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicContentRoutes.get('/search', async (c) => {
  const userId = await ownerId(c)
  const { page, limit, pageValid } = pageQuery(c)
  if (!pageValid) {
    return c.json({ query: (c.req.query('q') ?? '').trim().slice(0, 200), engine: 'fts', ...emptyPage(limit) }, 200, {
      'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
    })
  }
  const query = (c.req.query('q') ?? '').trim().slice(0, 200)
  const result = await searchPublishedPosts(c.env.DB, userId, query, page, limit)
  const [tags, counts] = await Promise.all([
    listPostTags(c.env.DB, userId, result.rows.map((row) => row.id)),
    likeCounts(c.env.DB, userId, result.rows.map((row) => row.id)),
  ])
  return c.json({
    query,
    engine: result.engine,
    items: result.rows.map((row) => toBlogSummary(row, tags.get(row.id) ?? [], counts.get(row.id) ?? 0)),
    page,
    limit,
    total: result.total,
    nextCursor: null,
  }, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

/**
 * How many feed entries may carry a body when a caller explicitly asks for one.
 *
 * RSS and Atom print the first 50 entries; the sitemap and llms routes call this endpoint without
 * the parameter, so their response never grows. Reading 50 snapshots once per cache miss is the
 * deliberate price of full-text feeds; the list itself stays unpaged for sitemap coverage.
 */
const FEED_CONTENT_LIMIT = 50
const FEED_CONTENT_MAX_BYTES = 8 * 1024 * 1024

blogPublicContentRoutes.get('/feeds', async (c) => {
  const userId = await ownerId(c)
  const [settings, counts] = await Promise.all([
    loadBlogSettings(c.env.DB, userId),
    blogCounts(c.env.DB, userId),
  ])
  const { rows } = await listPublishedPostsFiltered(c.env.DB, userId, { unpaged: true, excludeEncrypted: true })
  const [tags, likes] = await Promise.all([
    listPostTags(c.env.DB, userId, rows.map((row) => row.id)),
    likeCounts(c.env.DB, userId, rows.map((row) => row.id)),
  ])
  const includeContent = c.req.query('includeContent') === '1'
  const bodies = new Map<string, string>()
  if (includeContent) {
    let contentBytes = 0
    for (const row of rows.slice(0, FEED_CONTENT_LIMIT)) {
      const render = await readRenderSnapshot(c.env.FILES, row)
      const html = render?.html ?? ''
      if (!html) continue
      contentBytes += new TextEncoder().encode(html).byteLength
      if (contentBytes > FEED_CONTENT_MAX_BYTES) break
      bodies.set(row.id, html)
    }
  }
  const posts = rows.map((row, index) => {
    const summary = toBlogSummary(row, tags.get(row.id) ?? [], likes.get(row.id) ?? 0)
    const html = index < FEED_CONTENT_LIMIT ? bodies.get(row.id) : undefined
    return html ? { ...summary, contentHtml: html } : summary
  })
  return c.json({
    site: await resolvePublicBlogMusic(c.env, c.env.DB, userId, publicSite(settings, counts)),
    posts,
  }, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicContentRoutes.get('/posts/:slug/adjacent', async (c) => {
  const userId = await ownerId(c)
  const row = await findPublishedPost(c.env.DB, userId, c.req.param('slug'))
  if (!row) throw ApiError.notFound('Post not found')
  const adjacent = await findAdjacentPosts(c.env.DB, userId, row)
  const ids = [adjacent.previous?.id, adjacent.next?.id].filter((id): id is string => Boolean(id))
  const [tags, likes] = await Promise.all([
    listPostTags(c.env.DB, userId, ids),
    likeCounts(c.env.DB, userId, ids),
  ])
  return c.json({
    previous: adjacent.previous
      ? toBlogSummary(adjacent.previous, tags.get(adjacent.previous.id) ?? [], likes.get(adjacent.previous.id) ?? 0)
      : null,
    next: adjacent.next
      ? toBlogSummary(adjacent.next, tags.get(adjacent.next.id) ?? [], likes.get(adjacent.next.id) ?? 0)
      : null,
  }, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicContentRoutes.get('/posts/:slug/render', async (c) => {
  const userId = await ownerId(c)
  const row = await findPublishedPost(c.env.DB, userId, c.req.param('slug'))
  if (!row) throw ApiError.notFound('Post not found')
  if (row.encrypted === 1 && !(await verifyUnlockToken(c.env, row.id, c.req.header('x-blog-unlock'), row.password_hash))) {
    throw new ApiError(403, 'forbidden', 'This post is protected', {
      protected: true,
      hint: row.password_hint,
    })
  }
  const render = await readRenderSnapshot(c.env.FILES, row)
  if (!render) throw ApiError.notFound('This post has no render yet')
  if (row.encrypted === 1) return c.json(render, 200, { 'Cache-Control': 'private, no-store' })
  const etag = `"${row.render_hash}"`
  if (c.req.header('if-none-match') === etag) return c.body(null, 304, { ETag: etag })
  return c.json(render, 200, {
    ETag: etag,
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicContentRoutes.get('/pages', async (c) => {
  const userId = await ownerId(c)
  return c.json({ items: await listPublishedPages(c.env.DB, userId) }, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicContentRoutes.get('/pages/:slug', async (c) => {
  const userId = await ownerId(c)
  const page = await getPublishedPage(c.env.DB, userId, c.req.param('slug'))
  if (!page) throw ApiError.notFound('Page not found')
  return c.json(page, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicContentRoutes.get('/categories', async (c) => {
  const userId = await ownerId(c)
  const { results } = await c.env.DB
    .prepare(
      `SELECT c.id, c.name, c.slug, c.description, c.position, COUNT(p.id) AS count
       FROM blog_categories c
       LEFT JOIN blog_posts p ON p.category_id = c.id AND p.user_id = c.user_id
         AND ${BLOG_PUBLIC_POST_SQL} AND p.encrypted = 0
         AND p.published_at <= (strftime('%s','now') * 1000)
       WHERE c.user_id = ?1
       GROUP BY c.id
       ORDER BY c.position, c.name`,
    )
    .bind(userId)
    .all<{ id: string; name: string; slug: string; description: string; position: number; count: number }>()
  return c.json({ items: results })
})

blogPublicContentRoutes.get('/tags', async (c) => {
  const userId = await ownerId(c)
  const { results } = await c.env.DB
    .prepare(
      `SELECT t.id, t.name, t.slug, t.color, COUNT(p.id) AS count
       FROM blog_tags t
       LEFT JOIN blog_post_tags pt ON pt.tag_id = t.id AND pt.user_id = t.user_id
       LEFT JOIN blog_posts p ON p.id = pt.post_id AND p.user_id = pt.user_id
         AND ${BLOG_PUBLIC_POST_SQL} AND p.encrypted = 0
         AND p.published_at <= (strftime('%s','now') * 1000)
       WHERE t.user_id = ?1
       GROUP BY t.id
       ORDER BY t.position, t.name`,
    )
    .bind(userId)
    .all<{ id: string; name: string; slug: string; color: string | null; count: number }>()
  return c.json({ items: results })
})

blogPublicContentRoutes.get('/series', async (c) => {
  const userId = await ownerId(c)
  const { results } = await c.env.DB
    .prepare(
      `SELECT s.id, s.slug, s.title, s.description, s.overview, s.status, s.position,
              COUNT(p.id) AS count
       FROM blog_series s
       LEFT JOIN blog_posts p ON p.series_id = s.id AND p.user_id = s.user_id
         AND ${BLOG_PUBLIC_POST_SQL} AND p.encrypted = 0
         AND p.published_at <= (strftime('%s','now') * 1000)
       WHERE s.user_id = ?1
       GROUP BY s.id
       ORDER BY s.position, s.title`,
    )
    .bind(userId)
    .all<{
      id: string
      slug: string
      title: string
      description: string
      overview: string
      status: string
      position: number
      count: number
    }>()
  return c.json({ items: results.map((row) => ({ ...row, name: row.title })) })
})

blogPublicContentRoutes.get('/permalink', async (c) => {
  const userId = await ownerId(c)
  const settings = await loadBlogSettings(c.env.DB, userId)
  if ((settings.permalink as { enable?: boolean }).enable !== true) return c.json({ found: false })
  const raw = (c.req.query('path') ?? '').trim().slice(0, 320)
  const normalized = raw.replace(/^\/+|\/+$/g, '')
  if (!normalized || normalized.includes('?') || normalized.includes('#') || normalized.split('/').includes('..')) {
    return c.json({ found: false })
  }
  const row = await findPublishedPostByPermalink(c.env.DB, userId, normalized)
    ?? await findPublishedPostByPermalink(c.env.DB, userId, `/${normalized}`)
  return c.json(row ? { found: true, slug: row.slug } : { found: false })
})

blogPublicContentRoutes.get('/calendar', async (c) => {
  const userId = await ownerId(c)
  const { results } = await c.env.DB
    .prepare(
      `SELECT p.slug, p.title, p.published_at AS publishedAt
       FROM blog_posts p
       WHERE p.user_id = ?1 AND ${BLOG_PUBLIC_POST_SQL}
         AND p.encrypted = 0
         AND p.published_at <= (strftime('%s','now') * 1000)
       ORDER BY p.published_at ASC
       LIMIT 2000`,
    )
    .bind(userId)
    .all<{ slug: string; title: string; publishedAt: number }>()
  return c.json({ items: results })
})


blogPublicContentRoutes.get('/posts/:slug', async (c) => {
  const userId = await ownerId(c)
  const row = await findPublishedPost(c.env.DB, userId, c.req.param('slug'))
  if (!row) throw ApiError.notFound('Post not found')
  const unlocked = row.encrypted !== 1 || (await verifyUnlockToken(c.env, row.id, c.req.header('x-blog-unlock'), row.password_hash))
  if (!unlocked) throw new ApiError(403, 'forbidden', 'This post is protected', {
    protected: true,
    hint: row.password_hint,
  })
  // The reading runtime replays this endpoint to re-render a body over the snapshot that the page
  // already fetched. A body read is not another visit, so an internal caller sets `x-blog-view: none`
  // and the endpoint answers with the stored count without writing. Only the SSR page open counts.
  const countView = c.req.header('x-blog-view') !== 'none' && row.encrypted !== 1
  const [tags, likes, viewSettings] = await Promise.all([
    listPostTags(c.env.DB, userId, [row.id]),
    row.encrypted === 1 ? Promise.resolve(0) : oneLikeCount(c.env.DB, userId, row.id),
    loadBlogSettings(c.env.DB, userId),
  ])
  const render = await readRenderSnapshot(c.env.FILES, row)
  const siteUrl = String((viewSettings.site as { url?: unknown }).url ?? '').replace(/\/+$/, '')
  const canonicalPath = row.permalink ? `/${row.permalink.replace(/^\/+|\/+$/g, '')}` : `/posts/${encodeURIComponent(row.slug)}`
  const seo = {
    canonical: siteUrl ? `${siteUrl}${canonicalPath}` : '',
    noindex: row.encrypted === 1,
    ogImage: row.cover_asset_id ? `${siteUrl}/api/blog/assets/${row.cover_asset_id}` : null,
  }
  const detail: BlogPostDetail = {
    ...toBlogSummary(row, tags.get(row.id) ?? [], likes),
    content: render?.markdown ?? null,
    seo,
    headings: render?.headings ?? [],
    render,
    renderStatus: row.render_status,
    commentsEnabled: row.comments_enabled === 1,
    license: row.license,
    alias: row.alias,
    permalink: row.permalink,
    viewCount: row.view_count + (countView ? 1 : 0),
  }
  if (countView) {
    const now = Date.now()
    c.executionCtx.waitUntil(recordBlogView(
      c.env.DB,
      userId,
      row.id,
      blogDayKey(now, blogSiteTimeZone(viewSettings)),
      visitorOf(c),
      now,
    ).catch((error) => {
      console.warn('[inkstone] blog view stat could not be recorded', error)
    }))
  }
  return c.json(detail, 200, {
    'Cache-Control': row.encrypted === 1
      ? 'private, no-store'
      : 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicContentRoutes.post('/posts/:slug/unlock', async (c) => {
  const userId = await ownerId(c)
  const row = await findPublishedPost(c.env.DB, userId, c.req.param('slug'))
  if (!row) throw ApiError.notFound('Post not found')
  if (row.encrypted !== 1) return c.json({ token: null, expiresAt: null })
  if (!row.password_hash) throw unlockNotConfigured()
  if (!unlockSecret(c.env)) throw unlockNotConfigured()
  const body = await readJson<{ password?: unknown }>(c, 4096)
  const password = typeof body.password === 'string' ? body.password : ''
  if (!password || password.length > 200) throw ApiError.badRequest('Password required')
  const ip = requestClientIp(c)
  await guardUnlockAttempt(c.env.DB, row.id, ip)
  if (!(await verifyPassword(password, row.password_hash))) {
    throw new ApiError(403, 'forbidden', 'Incorrect password', {
      protected: true,
      hint: row.password_hint,
    })
  }
  await clearUnlockAttempts(c.env.DB, row.id, ip)
  const token = await issueUnlockToken(c.env, row.id, row.password_hash)
  if (!token) throw unlockNotConfigured()
  return c.json({ token, expiresAt: unlockExpiry() }, 200, { 'Cache-Control': 'private, no-store' })
})

