import { Hono, type Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readFormDataWithinLimit, readJson, requestClientIp } from '../lib/request'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { sha256Hex } from '../lib/encoding'
import { blogSiteTimeZone, publicBlogSite } from '@shared/blog/settings'
import { blogDayKey } from '@shared/blog/time'
import { normalizeLinkUrl } from '@shared/nav/model'
import type { BlogPostDetail } from '@shared/blog/model'
import { verifyPassword } from '../lib/password'
import { MusicStore } from '../music/store'
import { MUSIC_COVER_CACHE_CONTROL, readMusicObjectStream } from '../music/storage'
import { serveMusicStream } from '../music/stream'
import { requireBlogProxy } from './guard'
import { resolvePublicBlogMusic, verifyBlogMediaToken } from './music-library'
import {
  clearUnlockAttempts,
  guardUnlockAttempt,
  issueUnlockToken,
  unlockExpiry,
  unlockNotConfigured,
  unlockSecret,
  verifyUnlockToken,
} from './unlock'
import {
  createBlogComment,
  discussionSettings,
  listApprovedComments,
} from './comments'
import { applyFriend, listPublicFriends, resolveFriendIcon } from './friends'
import { uploadMedia } from './media'
import { renderSVG } from 'uqr'
import { getPublishedPage, listPublishedPages } from './pages'
import { sanitizeBlogHtml } from './sanitize'
import { canReadBlogAsset } from './asset-access'
import { BLOG_PUBLIC_POST_SQL } from './visibility'
import { listPublicCollection } from './collections'
import { blogAuthorPage } from './author'
import { readBlogPreview } from './preview'
import {
  BLOG_VISITOR_COOKIE,
  applyEngagement,
  likeCounts,
  listSavedPosts,
  oneLikeCount,
  readEngagement,
  validVisitorId,
  visitorHash,
} from './engagement'
import {
  confirmNewsletter,
  subscribeNewsletter,
  unsubscribeNewsletter,
  sendBlogOwnerNotification,
} from './newsletter'
import {
  blogArchive,
  blogCounts,
  blogOwnerUserId,
  findAdjacentPosts,
  findPublishedPost,
  findPublishedPostByAlias,
  findPublishedPostByPermalink,
  recordBlogView,
  listPostTags,
  listPublishedPostsFiltered,
  loadBlogSettings,
  searchPublishedPosts,
  readRenderSnapshot,
  toBlogSummary,
} from './store'

export const blogPublicRoutes = new Hono<AppBindings>()

blogPublicRoutes.use('*', requireBlogProxy)

async function ownerId(c: Context<AppBindings>): Promise<string> {
  const id = await blogOwnerUserId(c.env.DB)
  if (!id) throw ApiError.notFound('The blog owner has not been configured')
  return id
}

function publicSite(settings: Parameters<typeof publicBlogSite>[0], counts: Parameters<typeof publicBlogSite>[1]) {
  const site = publicBlogSite(settings, counts)
  site.widgets = site.widgets.map((widget) => widget.type === 'custom'
    ? { ...widget, config: { ...widget.config, html: sanitizeBlogHtml(String(widget.config.html ?? '')) } }
    : widget)
  site.footer = { ...site.footer, html: sanitizeBlogHtml(site.footer.html) }
  return site
}

/**
 * Reads the page envelope. A page is only valid as a positive integer: `-1`, `0`, `abc` and
 * `1.5` are caller errors rather than "start over", and the routes answer them with an empty page.
 * A numeric page far past the last row is valid but naturally selects nothing.
 */
function pageQuery(c: Context<AppBindings>): { page: number; limit: number; pageValid: boolean } {
  const rawPage = c.req.query('page')
  const page = rawPage === undefined || rawPage === '' ? 1 : Number(rawPage)
  const rawLimit = Number(c.req.query('limit') ?? '10')
  return {
    page: Number.isSafeInteger(page) && page >= 1 ? page : 0,
    limit: Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.trunc(rawLimit))) : 10,
    pageValid: Number.isSafeInteger(page) && page >= 1,
  }
}

function emptyPage(limit: number) {
  return { items: [], page: 0, limit, total: 0, nextCursor: null }
}

function visitorOf(c: Context<AppBindings>): string | null {
  return validVisitorId(c.req.header('x-blog-visitor'))
    ?? validVisitorId(getCookie(c, BLOG_VISITOR_COOKIE))
}

async function guardNewsletter(c: Context<AppBindings>, action: string, maxAttempts = 8): Promise<void> {
  const ipHash = await sha256Hex(`${requestClientIp(c)}|blog-newsletter|${action}`)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{
      key: `blog-newsletter:${action}:${ipHash}`,
      maxAttempts,
      windowMs: 60 * 60 * 1000,
      lockMs: 15 * 60 * 1000,
    }]),
    'Too many newsletter requests',
  )
}

/** The canonical address an alias should land on, mirroring the blog's own `postUrl`. */
function aliasTarget(row: { slug: string; permalink: string }, permalinkEnabled: boolean): string {
  if (permalinkEnabled && row.permalink) {
    const path = row.permalink.trim().replace(/^\/+|\/+$/g, '')
    if (path && !path.includes('..')) return '/' + path.split('/').map(encodeURIComponent).join('/')
  }
  return `/posts/${encodeURIComponent(row.slug)}`
}

blogPublicRoutes.get('/site', async (c) => {
  const userId = await ownerId(c)
  const [settings, counts] = await Promise.all([
    loadBlogSettings(c.env.DB, userId),
    blogCounts(c.env.DB, userId),
  ])
  return c.json(await resolvePublicBlogMusic(c.env, c.env.DB, userId, publicSite(settings, counts)), 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicRoutes.get('/posts', async (c) => {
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

blogPublicRoutes.get('/authors/:slug', async (c) => {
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

blogPublicRoutes.get('/preview/:token', async (c) => {
  const detail = await readBlogPreview(c.env.DB, c.req.param('token'))
  if (!detail) throw ApiError.notFound('This preview link is invalid or has expired')
  return c.json(detail, 200, {
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
  })
})

blogPublicRoutes.get('/archive', async (c) => {
  const userId = await ownerId(c)
  const settings = await loadBlogSettings(c.env.DB, userId)
  return c.json({ years: await blogArchive(c.env.DB, userId, blogSiteTimeZone(settings)) }, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicRoutes.get('/search', async (c) => {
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

blogPublicRoutes.get('/feeds', async (c) => {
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

blogPublicRoutes.get('/posts/:slug/adjacent', async (c) => {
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

blogPublicRoutes.get('/posts/:slug/render', async (c) => {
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

blogPublicRoutes.get('/pages', async (c) => {
  const userId = await ownerId(c)
  return c.json({ items: await listPublishedPages(c.env.DB, userId) }, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicRoutes.get('/pages/:slug', async (c) => {
  const userId = await ownerId(c)
  const page = await getPublishedPage(c.env.DB, userId, c.req.param('slug'))
  if (!page) throw ApiError.notFound('Page not found')
  return c.json(page, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})

blogPublicRoutes.get('/posts/:slug/comments', async (c) => {
  const userId = await ownerId(c)
  const row = await findPublishedPost(c.env.DB, userId, c.req.param('slug'))
  if (!row) throw ApiError.notFound('Post not found')
  if (row.encrypted === 1 && !(await verifyUnlockToken(c.env, row.id, c.req.header('x-blog-unlock'), row.password_hash))) {
    throw new ApiError(403, 'forbidden', 'This post is protected', {
      protected: true,
      hint: row.password_hint,
    })
  }
  const blogSettings = await loadBlogSettings(c.env.DB, userId)
  const provider = (blogSettings.comment as { provider?: string }).provider ?? 'local'
  const settings = discussionSettings(blogSettings)
  const closedByAge = settings.autoCloseDays > 0 && row.published_at !== null
    && row.published_at < Date.now() - settings.autoCloseDays * 24 * 60 * 60 * 1000
  const enabled = provider !== 'none' && settings.enabled && row.comments_enabled === 1 && !closedByAge
  return c.json({
    enabled,
    discussion: {
      requireNameEmail: settings.requireNameEmail,
      requireApproval: settings.requireApproval,
      allowReplies: settings.allowReplies,
      maxLength: settings.maxLength,
    },
    items: enabled ? await listApprovedComments(c.env.DB, userId, row.id) : [],
  })
})

blogPublicRoutes.post('/posts/:slug/comments', async (c) => {
  const userId = await ownerId(c)
  const row = await findPublishedPost(c.env.DB, userId, c.req.param('slug'))
  if (!row) throw ApiError.notFound('Post not found')
  if (row.encrypted === 1 && !(await verifyUnlockToken(c.env, row.id, c.req.header('x-blog-unlock'), row.password_hash))) {
    throw new ApiError(403, 'forbidden', 'This post is protected', {
      protected: true,
      hint: row.password_hint,
    })
  }
  const blogSettings = await loadBlogSettings(c.env.DB, userId)
  const provider = (blogSettings.comment as { provider?: string }).provider ?? 'local'
  const settings = discussionSettings(blogSettings)
  const closedByAge = settings.autoCloseDays > 0 && row.published_at !== null
    && row.published_at < Date.now() - settings.autoCloseDays * 24 * 60 * 60 * 1000
  if (provider === 'none' || !settings.enabled || row.comments_enabled === 0 || closedByAge) {
    throw ApiError.badRequest('Comments are closed on this post')
  }
  const body = await readJson<Record<string, unknown>>(c, 16 * 1024)
  if (typeof body.website === 'string' && body.website.trim()) {
    throw ApiError.badRequest('Invalid comment')
  }
  const string = (key: string, max: number): string =>
    typeof body[key] === 'string' ? body[key].slice(0, max) : ''
  try {
    const commentContent = string('content', settings.maxLength + 1)
    const created = await createBlogComment(c.env.DB, userId, row.id, {
      authorName: string('authorName', 80),
      email: string('email', 254),
      url: string('url', 300),
      content: commentContent,
      parentId: typeof body.parentId === 'string' && body.parentId ? body.parentId : null,
      ip: requestClientIp(c),
      userAgent: c.req.header('user-agent') ?? '',
    }, settings)
    c.executionCtx.waitUntil(sendBlogOwnerNotification(
      c.env,
      userId,
      `New comment on ${row.title}`,
      `${created.comment?.authorName || 'Reader'} (${created.status}):\n${commentContent}`,
    ).catch((error) => {
      console.warn('[inkstone] blog comment notification failed', error)
    }))
    return c.json(created, 201)
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message === 'comment_rate_limited') {
      throw new ApiError(429, 'too_many_attempts', 'Please wait before commenting again')
    }
    if (message === 'comment_queue_full') {
      throw new ApiError(429, 'too_many_attempts', 'The comment queue is full')
    }
    if (message === 'comment_too_long') throw ApiError.badRequest('The comment is too long')
    if (message === 'comment_closed') throw ApiError.badRequest('Comments are closed on this post')
    if (message === 'comment_replies_disabled') throw ApiError.badRequest('Replies are turned off')
    if (message === 'comment_parent_missing') throw ApiError.badRequest('The comment being replied to is gone')
    throw error
  }
})

blogPublicRoutes.get('/posts/:slug', async (c) => {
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

blogPublicRoutes.post('/posts/:slug/unlock', async (c) => {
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

blogPublicRoutes.post('/newsletter/subscribe', async (c) => {
  const userId = await ownerId(c)
  await guardNewsletter(c, 'subscribe')
  const body = await readJson<Record<string, unknown>>(c, 8 * 1024)
  if (typeof body.website === 'string' && body.website.trim()) {
    return c.json({ status: 'pending', emailSent: false, delivery: 'ignored' }, 200, { 'Cache-Control': 'no-store' })
  }
  const email = typeof body.email === 'string' ? body.email : ''
  try {
    const result = await subscribeNewsletter(
      c.env,
      userId,
      email,
      typeof body.source === 'string' ? body.source : undefined,
    )
    return c.json(result, 200, { 'Cache-Control': 'no-store' })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message === 'newsletter_invalid_email') throw ApiError.badRequest('Enter a valid email address')
    if (message === 'newsletter_rate_limited') throw new ApiError(429, 'too_many_attempts', 'Please wait before requesting another confirmation email')
    throw error
  }
})

blogPublicRoutes.post('/newsletter/confirm', async (c) => {
  const userId = await ownerId(c)
  await guardNewsletter(c, 'confirm', 60)
  const body = await readJson<{ token?: unknown }>(c, 4 * 1024)
  const token = typeof body.token === 'string' ? body.token.trim() : ''
  if (!token || token.length > 200) throw ApiError.badRequest('A confirmation token is required')
  return c.json(await confirmNewsletter(c.env, userId, token), 200, { 'Cache-Control': 'no-store' })
})

blogPublicRoutes.post('/newsletter/unsubscribe', async (c) => {
  const userId = await ownerId(c)
  await guardNewsletter(c, 'unsubscribe', 60)
  const body = await readJson<{ token?: unknown }>(c, 4 * 1024)
  const token = typeof body.token === 'string' ? body.token.trim() : ''
  if (!token || token.length > 200) throw ApiError.badRequest('An unsubscribe token is required')
  return c.json(await unsubscribeNewsletter(c.env, userId, token), 200, { 'Cache-Control': 'no-store' })
})

blogPublicRoutes.get('/engagement/posts/:slug', async (c) => {
  const userId = await ownerId(c)
  const row = await findPublishedPost(c.env.DB, userId, c.req.param('slug'))
  if (!row || row.encrypted === 1) throw ApiError.notFound('Post not found')
  const visitor = visitorOf(c)
  const hash = visitor ? await visitorHash(userId, visitor) : null
  return c.json(await readEngagement(c.env.DB, userId, row.id, hash), 200, { 'Cache-Control': 'private, no-store' })
})

blogPublicRoutes.post('/engagement/posts/:slug', async (c) => {
  const userId = await ownerId(c)
  const row = await findPublishedPost(c.env.DB, userId, c.req.param('slug'))
  if (!row || row.encrypted === 1) throw ApiError.notFound('Post not found')
  const visitor = visitorOf(c)
  if (!visitor) throw ApiError.badRequest('A visitor identity is required')
  const body = await readJson<Record<string, unknown>>(c, 4 * 1024)
  const like = body.like === true ? true : body.like === false ? false : undefined
  const favorite = body.favorite === true ? true : body.favorite === false ? false : undefined
  if (like === undefined && favorite === undefined) throw ApiError.badRequest('Nothing to update')
  if ((body.like !== undefined && like === undefined) || (body.favorite !== undefined && favorite === undefined)) {
    throw ApiError.badRequest('Engagement values must be booleans')
  }
  const ipHash = await sha256Hex(`${requestClientIp(c)}|blog-engagement|${row.id}`)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{
      key: `blog-engagement:${ipHash}`,
      maxAttempts: 120,
      windowMs: 60 * 1000,
      lockMs: 60 * 1000,
    }]),
    'Too many engagement updates',
  )
  const hash = await visitorHash(userId, visitor)
  return c.json(await applyEngagement(c.env.DB, userId, row.id, hash, { like, favorite }), 200, {
    'Cache-Control': 'private, no-store',
  })
})

blogPublicRoutes.get('/engagement/saved', async (c) => {
  const userId = await ownerId(c)
  const { page, limit } = pageQuery(c)
  const visitor = visitorOf(c)
  if (!visitor) return c.json({ items: [], page, limit, total: 0 }, 200, { 'Cache-Control': 'private, no-store' })
  const hash = await visitorHash(userId, visitor)
  return c.json(await listSavedPosts(c.env.DB, userId, hash, page, limit), 200, { 'Cache-Control': 'private, no-store' })
})

blogPublicRoutes.get('/categories', async (c) => {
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

blogPublicRoutes.get('/tags', async (c) => {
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

blogPublicRoutes.get('/series', async (c) => {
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

blogPublicRoutes.get('/permalink', async (c) => {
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

blogPublicRoutes.get('/calendar', async (c) => {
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

blogPublicRoutes.get('/assets/:id', async (c) => {
  const userId = await ownerId(c)
  const row = await c.env.DB
    .prepare(`SELECT object_key, mime, kind FROM blog_assets WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, c.req.param('id'))
    .first<{ object_key: string; mime: string; kind: string }>()
  if (!row) throw ApiError.notFound('Asset not found')
  if (!await canReadBlogAsset(c.env, c.env.DB, userId, c.req.param('id'), c.req.header('x-blog-unlock'), c.req.header('x-blog-album-unlock'))) {
    throw ApiError.notFound('Asset not found')
  }
  if (!c.env.FILES) throw new ApiError(503, 'storage_unavailable', 'Blog storage is not configured')
  const object = await c.env.FILES.get(row.object_key)
  if (!object) throw ApiError.notFound('Asset not found')
  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': row.mime || object.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': row.kind === 'pending-icon' ? 'no-store' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      ...(object.httpEtag ? { ETag: object.httpEtag } : {}),
    },
  })
})

blogPublicRoutes.get('/redirect', async (c) => {
  const userId = await ownerId(c)
  const from = c.req.query('path') ?? ''
  if (!from.startsWith('/')) return c.json({ found: false })
  const path = from.split('?')[0]
  const row = await c.env.DB.prepare(
    `SELECT to_slug, status FROM blog_redirects WHERE user_id = ?1 AND from_slug = ?2`,
  ).bind(userId, path).first<{ to_slug: string; status: number }>()
  // An explicit redirect always wins; an article alias is the fallback for paths the redirect table
  // does not own. Both are site-relative, so the blog can append its own query and stay on origin.
  if (row) return c.json({ found: true, to: row.to_slug, status: row.status }, 200, { 'Cache-Control': 'public, max-age=0, s-maxage=60' })
  let aliasPath = path
  try {
    aliasPath = decodeURIComponent(path)
  } catch {
    // A malformed escape must not become a 500: the raw path simply will not match an alias.
  }
  const aliasRow = await findPublishedPostByAlias(c.env.DB, userId, aliasPath)
  if (!aliasRow) return c.json({ found: false })
  const settings = await loadBlogSettings(c.env.DB, userId)
  const permalinkEnabled = (settings.permalink as { enable?: boolean }).enable === true
  return c.json(
    { found: true, to: aliasTarget(aliasRow, permalinkEnabled), status: 301 },
    200,
    { 'Cache-Control': 'public, max-age=0, s-maxage=60' },
  )
})

blogPublicRoutes.post('/collections/albums/:slug/unlock', async (c) => {
  const userId = await ownerId(c)
  const album = await c.env.DB.prepare(
    `SELECT id, password_hash, password_hint FROM blog_albums WHERE user_id = ?1 AND slug = ?2 AND published_at IS NOT NULL AND published_at <= ?3`,
  ).bind(userId, c.req.param('slug'), Date.now()).first<{ id: string; password_hash: string | null; password_hint: string }>()
  if (!album) throw ApiError.notFound('Album not found')
  if (!album.password_hash) return c.json({ token: null, notProtected: true }, 200, { 'Cache-Control': 'no-store' })
  const body = await readJson<{ password?: unknown }>(c, 4096)
  const password = typeof body.password === 'string' ? body.password : ''
  const target = `album:${album.id}`
  const ip = requestClientIp(c)
  await guardUnlockAttempt(c.env.DB, target, ip)
  if (!(await verifyPassword(password, album.password_hash))) throw new ApiError(403, 'wrong_password', 'Incorrect password')
  await clearUnlockAttempts(c.env.DB, target, ip)
  const token = await issueUnlockToken(c.env, target, album.password_hash)
  if (!token) throw unlockNotConfigured()
  return c.json({ token, expiresAt: unlockExpiry() }, 200, { 'Cache-Control': 'no-store' })
})

blogPublicRoutes.get('/collections/albums/:slug', async (c) => {
  const userId = await ownerId(c)
  const album = await c.env.DB.prepare(
    `SELECT * FROM blog_albums WHERE user_id = ?1 AND slug = ?2 AND published_at IS NOT NULL AND published_at <= ?3`,
  ).bind(userId, c.req.param('slug'), Date.now()).first<Record<string, unknown>>()
  if (!album) throw ApiError.notFound('Album not found')
  if (typeof album.password_hash === 'string' && album.password_hash
    && !(await verifyUnlockToken(c.env, `album:${album.id}`, c.req.header('x-blog-album-unlock'), album.password_hash))) {
    throw new ApiError(403, 'forbidden', 'This album is protected', { protected: true, hint: album.password_hint })
  }
  const { results: photos } = await c.env.DB.prepare(
    `SELECT id, asset_id, caption, alt, taken_at, position FROM blog_photos
     WHERE user_id = ?1 AND album_id = ?2 ORDER BY position, id`,
  ).bind(userId, String(album.id)).all<{ id: string; asset_id: string; caption: string; alt: string; taken_at: string; position: number }>()
  return c.json({
    album: {
      id: album.id, slug: album.slug, title: album.title, description: album.description,
      coverUrl: album.cover_asset_id ? `/api/blog/assets/${album.cover_asset_id}` : null,
      date: album.date, location: album.location,
      tags: (() => { try { const parsed = JSON.parse(String(album.tags ?? '[]')) as unknown; return Array.isArray(parsed) ? parsed : [] } catch { return [] } })(),
      layout: typeof album.layout === 'string' && album.layout ? album.layout : 'grid',
      columns: album.columns, publishedAt: album.published_at,
    },
    photos: photos.map((photo) => ({
      id: photo.id, assetId: photo.asset_id, url: `/api/blog/assets/${photo.asset_id}`,
      caption: photo.caption, alt: photo.alt, takenAt: photo.taken_at, position: photo.position,
    })),
  }, 200, { 'Cache-Control': 'no-store' })
})

blogPublicRoutes.get('/collections/compass', async (c) => {
  const userId = await ownerId(c)
  const { results: shelves } = await c.env.DB.prepare(
    `SELECT id, key, name, icon, blurb, position FROM blog_compass_shelves WHERE user_id = ?1 ORDER BY position, name`,
  ).bind(userId).all<Record<string, unknown>>()
  const { results: entries } = await c.env.DB.prepare(
    `SELECT shelf_id, label, href, note, icon, image, position FROM blog_compass_entries
     WHERE user_id = ?1 ORDER BY position, label`,
  ).bind(userId).all<Record<string, unknown>>()
  const byShelf = new Map<string, Record<string, unknown>[]>()
  for (const entry of entries) {
    const key = String(entry.shelf_id)
    const list = byShelf.get(key) ?? []
    list.push(entry)
    byShelf.set(key, list)
  }
  return c.json({
    items: shelves.map((shelf) => ({ ...shelf, entries: byShelf.get(String(shelf.id)) ?? [] })),
  }, 200, { 'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300' })
})

blogPublicRoutes.get('/friends', async (c) => {
  const userId = await ownerId(c)
  return c.json(await listPublicFriends(c.env.DB, userId), 200, {
    'Cache-Control': 'no-store',
  })
})

blogPublicRoutes.post('/friends/apply', async (c) => {
  const userId = await ownerId(c)
  const body = await readJson<Record<string, unknown>>(c, 16 * 1024)
  if (typeof body.website === 'string' && body.website.trim()) {
    throw ApiError.badRequest('Invalid friend application')
  }
  const ipKey = `blog-friend-apply:${await sha256Hex(`${requestClientIp(c)}|${userId}`)}`
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: ipKey, maxAttempts: 5, windowMs: 60 * 60 * 1000, lockMs: 60 * 60 * 1000 }]),
    'Too many friend requests',
  )
  try {
    return c.json(await applyFriend(c.env.DB, userId, body), 201)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest(error instanceof Error ? error.message : 'Check the friend application fields')
  }
})

blogPublicRoutes.post('/friends/icon', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, 4096)
  const url = typeof body.url === 'string' ? body.url : ''
  const ipKey = `blog-friend-icon:${await sha256Hex(`${requestClientIp(c)}|${url}`)}`
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: ipKey, maxAttempts: 20, windowMs: 60 * 60 * 1000, lockMs: 10 * 60 * 1000 }]),
    'Too many icon requests',
  )
  try {
    return c.json({ icon: await resolveFriendIcon(url) })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest('The icon could not be read')
  }
})

blogPublicRoutes.post('/friends/icon-upload', async (c) => {
  const userId = await ownerId(c)
  const ipKey = `blog-friend-icon-upload:${await sha256Hex(`${requestClientIp(c)}|${userId}`)}`
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: ipKey, maxAttempts: 10, windowMs: 60 * 60 * 1000, lockMs: 30 * 60 * 1000 }]),
    'Too many icon uploads',
  )
  const form = await readFormDataWithinLimit(c.req, 256 * 1024 + 64 * 1024).catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) throw ApiError.badRequest('Choose an image file')
  if (file.size <= 0 || file.size > 256 * 1024) throw ApiError.badRequest('The icon must be at most 256 KB')
  if (!/^image\/(png|jpeg|gif|webp|avif)$/i.test(file.type)) throw ApiError.badRequest('Choose a PNG, JPEG, GIF, WebP or AVIF image')
  try {
    const item = await uploadMedia({ FILES: c.env.FILES }, c.env.DB, userId, file, Date.now(), { pendingIcon: true, maxBytes: 256 * 1024 })
    return c.json({ icon: item.url }, 201)
  } catch (error) {
    throw ApiError.badRequest(error instanceof Error ? error.message : 'The icon could not be stored')
  }
})

blogPublicRoutes.get('/friends/qr', async (c) => {
  const raw = (c.req.query('url') ?? '').trim().slice(0, 2048)
  const url = normalizeLinkUrl(raw)
  if (!url || !/^https?:\/\//i.test(url)) throw ApiError.badRequest('Enter a valid http(s) address')
  const svg = renderSVG(url, { ecc: 'M', border: 2 })
  return new Response(svg, {
    status: 200,
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
    },
  })
})

const MUSIC_COVER_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
}

async function publicMusicTrack(c: Context<AppBindings>, kind: 'audio' | 'cover') {
  const userId = await ownerId(c)
  const trackId = c.req.param('trackId') ?? ''
  if (!trackId || !(await verifyBlogMediaToken(c.env, kind, userId, trackId, c.req.query('t')))) {
    throw ApiError.forbidden('The music link is invalid or has expired')
  }
  const track = await new MusicStore(c.env.DB, userId).getTrack(trackId)
  if (!track || !track.r2Key) throw ApiError.notFound('Track not found')
  return track
}

/**
 * The owner's audio, read through a short-lived token instead of an R2 key.
 *
 * `serveMusicStream` keeps its Range/ETag handling, so the browser seeks normally; the response stays
 * private because the token is per-track rather than a public object address.
 */
blogPublicRoutes.get('/music/audio/:trackId', async (c) => {
  const track = await publicMusicTrack(c, 'audio')
  return serveMusicStream(c.env, track, c.req.raw)
})

/** A cover image behind the same token; an uploaded cover is the only image read from R2 here. */
blogPublicRoutes.get('/music/cover/:trackId', async (c) => {
  const track = await publicMusicTrack(c, 'cover')
  if (!track.coverKey) throw ApiError.notFound('This track has no stored cover')
  const object = await readMusicObjectStream(c.env, track.coverKey)
  if (!object) throw ApiError.notFound('This track cover is no longer stored')
  const extension = track.coverKey.split('.').pop()?.toLowerCase() ?? ''
  const etag = object.etag
  if (etag && c.req.header('if-none-match')?.split(',').some((tag) => tag.trim() === etag)) {
    return c.body(null, 304, { ETag: etag })
  }
  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': object.contentType ?? MUSIC_COVER_MIME[extension] ?? 'application/octet-stream',
      'Content-Disposition': 'inline',
      'Cache-Control': MUSIC_COVER_CACHE_CONTROL,
      'X-Content-Type-Options': 'nosniff',
      ...(etag ? { ETag: etag } : {}),
      ...(object.size === null ? {} : { 'Content-Length': String(object.size) }),
    },
  })
})

blogPublicRoutes.get('/collections/:kind', async (c) => {
  const userId = await ownerId(c)
  // Friend links moved to the nav app; only its dedicated projection above may serve them.
  if (c.req.param('kind') === 'friends') throw ApiError.notFound('Collection not found')
  return c.json({ items: await listPublicCollection(c.env.DB, userId, c.req.param('kind')) }, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})
