import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { BLOG_COMMENT_STATUSES, type BlogCommentStatus } from '@shared/blog/model'
import { newId } from '../lib/id'
import { bulkSetCommentStatus, commentStats, listAdminComments, setCommentStatus } from './comments'
import { exportNewsletterSubscribers, listNewsletterSubscribers, newsletterCsv, rotateConfirmationToken, deleteNewsletterSubscriber } from './newsletter'
import { createNewsletterCampaign, listNewsletterCampaigns } from './newsletter-campaign'
import { loadBlogSettings } from './settings-store'
import { recordBlogAudit } from './audit-store'
import { pageQuery, userId } from './admin-route-utils'
import { mapBlogError } from './errors'

export const blogAdminEngagementRoutes = new Hono<AppBindings>()

function commentStatus(value: unknown): BlogCommentStatus {
  if (typeof value === 'string' && (BLOG_COMMENT_STATUSES as readonly string[]).includes(value)) {
    return value as BlogCommentStatus
  }
  throw ApiError.badRequest('Invalid comment status')
}


function newsletterStatusQuery(value: string | undefined): 'pending' | 'confirmed' | 'unsubscribed' | 'all' {
  return value === 'pending' || value === 'confirmed' || value === 'unsubscribed' ? value : 'all'
}

blogAdminEngagementRoutes.get('/newsletter/subscribers', async (c) => {
  const id = userId(c)
  const { page, limit } = pageQuery(c)
  return c.json(await listNewsletterSubscribers(c.env.DB, id, {
    status: newsletterStatusQuery(c.req.query('status')),
    q: (c.req.query('q') ?? '').slice(0, 200),
  }, page, limit))
})

blogAdminEngagementRoutes.get('/newsletter/subscribers/export', async (c) => {
  const id = userId(c)
  const rows = await exportNewsletterSubscribers(c.env.DB, id, {
    status: newsletterStatusQuery(c.req.query('status')),
    q: (c.req.query('q') ?? '').slice(0, 200),
  })
  await recordBlogAudit(c.env.DB, id, 'newsletter.export', 'newsletter', 'subscribers', { count: rows.length })
  return c.body(`\uFEFF${newsletterCsv(rows)}`, 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="inkstone-newsletter-subscribers.csv"',
    'Cache-Control': 'no-store',
  })
})

blogAdminEngagementRoutes.post('/newsletter/subscribers/:id/confirm-link', async (c) => {
  const id = userId(c)
  try {
    const link = await rotateConfirmationToken(c.env, id, c.req.param('id'))
    await recordBlogAudit(c.env.DB, id, 'newsletter.confirm_link', 'newsletter', c.req.param('id'), {})
    return c.json(link)
  } catch (error) {
    mapBlogError(error)
  }
})

blogAdminEngagementRoutes.get('/newsletter/campaigns', async (c) => {
  return c.json({ items: await listNewsletterCampaigns(c.env.DB, userId(c)) }, 200, { 'Cache-Control': 'no-store' })
})

blogAdminEngagementRoutes.post('/newsletter/campaigns', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 32 * 1024)
  try {
    const campaign = await createNewsletterCampaign(c.env, id, {
      subject: typeof payload.subject === 'string' ? payload.subject : '',
      content: typeof payload.content === 'string' ? payload.content : '',
      postId: typeof payload.postId === 'string' ? payload.postId : null,
    })
    await recordBlogAudit(c.env.DB, id, 'newsletter.campaign_create', 'newsletter', campaign.id, { total: campaign.total })
    return c.json(campaign, 201)
  } catch (error) {
    mapBlogError(error)
  }
})

blogAdminEngagementRoutes.delete('/newsletter/subscribers/:id', async (c) => {
  const id = userId(c)
  try {
    await deleteNewsletterSubscriber(c.env.DB, id, c.req.param('id'))
    await recordBlogAudit(c.env.DB, id, 'newsletter.subscriber_delete', 'newsletter', c.req.param('id'), {})
    return c.json({ ok: true })
  } catch (error) {
    mapBlogError(error)
  }
})

blogAdminEngagementRoutes.get('/comments', async (c) => {
  const id = userId(c)
  const { page, limit } = pageQuery(c)
  const rawStatus = c.req.query('status') ?? 'all'
  const status = rawStatus === 'all' ? 'all' : commentStatus(rawStatus)
  return c.json(await listAdminComments(c.env.DB, id, {
    status,
    q: (c.req.query('q') ?? '').trim().slice(0, 200),
    postId: c.req.query('postId') ?? null,
    page,
    limit,
  }))
})

blogAdminEngagementRoutes.get('/comments/stats', async (c) => {
  return c.json(await commentStats(c.env.DB, userId(c)))
})

blogAdminEngagementRoutes.post('/comments/:id/status', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 8 * 1024)
  const status = commentStatus(payload.status)
  await setCommentStatus(c.env.DB, id, c.req.param('id'), status)
  await recordBlogAudit(c.env.DB, id, 'comment.status', 'comment', c.req.param('id'), { status })
  return c.json({ ok: true, status })
})

blogAdminEngagementRoutes.delete('/comments/:id', async (c) => {
  const id = userId(c)
  await setCommentStatus(c.env.DB, id, c.req.param('id'), 'trash')
  await recordBlogAudit(c.env.DB, id, 'comment.trash', 'comment', c.req.param('id'), {})
  return c.json({ ok: true })
})

blogAdminEngagementRoutes.post('/comments/bulk', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 16 * 1024)
  const status = commentStatus(payload.status)
  const ids = Array.isArray(payload.ids)
    ? payload.ids.filter((value): value is string => typeof value === 'string' && value.length > 0).slice(0, 100)
    : []
  const updated = await bulkSetCommentStatus(c.env.DB, id, ids, status)
  await recordBlogAudit(c.env.DB, id, 'comment.bulk_status', 'comment', status, { ids, updated })
  return c.json({ ok: true, updated })
})

blogAdminEngagementRoutes.post('/comments/:id/reply', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 16 * 1024)
  const content = typeof payload.content === 'string' ? payload.content.trim().slice(0, 4_000) : ''
  if (!content) throw ApiError.badRequest('A reply is required')
  const parent = await c.env.DB.prepare(
    `SELECT id, post_id FROM blog_comments WHERE user_id = ?1 AND id = ?2 AND status = 'approved' AND deleted_at IS NULL`,
  ).bind(id, c.req.param('id')).first<{ id: string; post_id: string }>()
  if (!parent) throw ApiError.notFound('Comment not found')
  const [user, settings] = await Promise.all([
    c.env.DB.prepare(`SELECT name FROM users WHERE id = ?1`).bind(id).first<{ name: string }>(),
    loadBlogSettings(c.env.DB, id),
  ])
  const profile = settings.profile as { name?: string }
  const authorName = (user?.name || profile.name || 'Owner').slice(0, 80)
  const replyId = newId()
  const now = Date.now()
  await c.env.DB.prepare(
    `INSERT INTO blog_comments (
       id, user_id, post_id, parent_id, author_name, author_email_hash, author_url, content,
       status, ip_hash, user_agent_hash, created_at, updated_at, deleted_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, '', '', ?6, 'approved', '', '', ?7, ?7, NULL)`,
  ).bind(replyId, id, parent.post_id, parent.id, authorName, content, now).run()
  await recordBlogAudit(c.env.DB, id, 'comment.reply', 'comment', parent.id, { replyId })
  return c.json({ ok: true, id: replyId }, 201)
})
