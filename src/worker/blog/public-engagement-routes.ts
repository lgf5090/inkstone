import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson, requestClientIp } from '../lib/request'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { sha256Hex } from '../lib/encoding'
import { createBlogComment, discussionSettings, listApprovedComments } from './comments'
import { confirmNewsletter, sendBlogOwnerNotification, subscribeNewsletter, unsubscribeNewsletter } from './newsletter'
import { findPublishedPost } from './public-store'
import { verifyUnlockToken } from './unlock'
import { loadBlogSettings } from './settings-store'
import { applyEngagement, listSavedPosts, readEngagement, visitorHash } from './engagement'
import { mapBlogError } from './errors'
import { guardNewsletter, ownerId, pageQuery, visitorOf } from './public-route-utils'

export const blogPublicEngagementRoutes = new Hono<AppBindings>()

blogPublicEngagementRoutes.get('/posts/:slug/comments', async (c) => {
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
  const { page, limit, pageValid } = pageQuery(c)
  const comments = enabled && pageValid
    ? await listApprovedComments(c.env.DB, userId, row.id, page, limit)
    : { items: [], total: 0, page: pageValid ? page : 0, limit }
  return c.json({
    enabled,
    discussion: {
      requireNameEmail: settings.requireNameEmail,
      requireApproval: settings.requireApproval,
      allowReplies: settings.allowReplies,
      maxLength: settings.maxLength,
    },
    ...comments,
  })
})

blogPublicEngagementRoutes.post('/posts/:slug/comments', async (c) => {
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
    mapBlogError(error)
  }
})

blogPublicEngagementRoutes.post('/newsletter/subscribe', async (c) => {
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
    mapBlogError(error)
  }
})

blogPublicEngagementRoutes.post('/newsletter/confirm', async (c) => {
  const userId = await ownerId(c)
  await guardNewsletter(c, 'confirm', 60)
  const body = await readJson<{ token?: unknown }>(c, 4 * 1024)
  const token = typeof body.token === 'string' ? body.token.trim() : ''
  if (!token || token.length > 200) throw ApiError.badRequest('A confirmation token is required')
  return c.json(await confirmNewsletter(c.env, userId, token), 200, { 'Cache-Control': 'no-store' })
})

blogPublicEngagementRoutes.post('/newsletter/unsubscribe', async (c) => {
  const userId = await ownerId(c)
  await guardNewsletter(c, 'unsubscribe', 60)
  const queryToken = c.req.query('token')?.trim() ?? ''
  const body = queryToken ? {} : await readJson<{ token?: unknown }>(c, 4 * 1024)
  const token = queryToken || (typeof body.token === 'string' ? body.token.trim() : '')
  if (!token || token.length > 200) throw ApiError.badRequest('An unsubscribe token is required')
  return c.json(await unsubscribeNewsletter(c.env, userId, token), 200, { 'Cache-Control': 'no-store' })
})

blogPublicEngagementRoutes.get('/engagement/posts/:slug', async (c) => {
  const userId = await ownerId(c)
  const row = await findPublishedPost(c.env.DB, userId, c.req.param('slug'))
  if (!row || row.encrypted === 1) throw ApiError.notFound('Post not found')
  const visitor = visitorOf(c)
  const hash = visitor ? await visitorHash(userId, visitor) : null
  return c.json(await readEngagement(c.env.DB, userId, row.id, hash), 200, { 'Cache-Control': 'private, no-store' })
})

blogPublicEngagementRoutes.post('/engagement/posts/:slug', async (c) => {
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

blogPublicEngagementRoutes.get('/engagement/saved', async (c) => {
  const userId = await ownerId(c)
  const { page, limit } = pageQuery(c)
  const visitor = visitorOf(c)
  if (!visitor) return c.json({ items: [], page, limit, total: 0 }, 200, { 'Cache-Control': 'private, no-store' })
  const hash = await visitorHash(userId, visitor)
  return c.json(await listSavedPosts(c.env.DB, userId, hash, page, limit), 200, { 'Cache-Control': 'private, no-store' })
})

