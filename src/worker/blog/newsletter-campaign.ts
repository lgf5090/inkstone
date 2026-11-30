import type { BlogNewsletterCampaign, BlogNewsletterCampaignStatus } from '@shared/blog/model'
import type { Env } from '../env'
import { newId } from '../lib/id'
import { sendViaProvider } from '../email/outbound'
import { BlogError } from './errors'
import { errorLogContext } from '../lib/errors'
import { BLOG_PUBLIC_POST_SQL } from './visibility'
import { hashNewsletterToken, newNewsletterToken, newsletterDeliveryContext } from './newsletter'

interface CampaignRow {
  id: string
  subject: string
  post_id: string | null
  status: string
  total: number
  sent: number
  failed: number
  created_at: number
  completed_at: number | null
}

function campaign(row: CampaignRow): BlogNewsletterCampaign {
  const status: BlogNewsletterCampaignStatus = row.status === 'sending' || row.status === 'completed' || row.status === 'failed'
    ? row.status
    : 'queued'
  return {
    id: row.id,
    subject: row.subject,
    postId: row.post_id,
    status,
    total: row.total,
    sent: row.sent,
    failed: row.failed,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  }
}

export async function listNewsletterCampaigns(
  db: D1Database,
  userId: string,
  limit = 20,
): Promise<BlogNewsletterCampaign[]> {
  const { results } = await db.prepare(
    `SELECT id, subject, post_id, status, total, sent, failed, created_at, completed_at
       FROM blog_newsletter_campaigns WHERE user_id = ?1
      ORDER BY created_at DESC, id DESC LIMIT ?2`,
  ).bind(userId, Math.min(Math.max(limit, 1), 100)).all<CampaignRow>()
  return results.map(campaign)
}

export async function createNewsletterCampaign(
  env: Env,
  userId: string,
  input: { subject: string; content: string; postId?: string | null },
  now = Date.now(),
): Promise<BlogNewsletterCampaign> {
  const subject = input.subject.trim().slice(0, 200)
  const content = input.content.trim().slice(0, 20_000)
  if (!subject || !content) throw new BlogError('newsletter_campaign_invalid')
  const postId = input.postId?.trim() || null
  if (postId) {
    const post = await env.DB.prepare(
      `SELECT p.id FROM blog_posts p WHERE p.user_id = ?1 AND p.id = ?2
         AND ${BLOG_PUBLIC_POST_SQL} AND p.published_at <= ?3`,
    ).bind(userId, postId, now).first<{ id: string }>()
    if (!post) throw new BlogError('blog_post_missing')
  }
  const context = await newsletterDeliveryContext(env, userId)
  if (!context) throw new BlogError('newsletter_sender_missing')
  const id = newId()
  await env.DB.prepare(
    `INSERT INTO blog_newsletter_campaigns
       (id, user_id, subject, content, post_id, status, total, sent, failed, created_at, completed_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 'queued', 0, 0, 0, ?6, NULL)`,
  ).bind(id, userId, subject, content, postId, now).run()
  let total = 0
  let lastId = ''
  try {
    while (true) {
      const { results } = await env.DB.prepare(
        `SELECT id, email FROM blog_newsletter_subscribers
          WHERE user_id = ?1 AND status = 'confirmed' AND id > ?2
          ORDER BY id LIMIT 500`,
      ).bind(userId, lastId).all<{ id: string; email: string }>()
      if (results.length === 0) break
      for (let offset = 0; offset < results.length; offset += 12) {
        const batch = results.slice(offset, offset + 12)
        await env.DB.batch(batch.map((subscriber) => env.DB.prepare(
          `INSERT INTO blog_newsletter_campaign_recipients
             (user_id, campaign_id, subscriber_id, email, unsubscribe_token_hash, status, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, '', 'pending', ?5, ?5)`,
        ).bind(userId, id, subscriber.id, subscriber.email, now)))
      }
      total += results.length
      lastId = results[results.length - 1]!.id
    }
  } catch (error) {
    await env.DB.prepare(
      `UPDATE blog_newsletter_campaigns SET status = 'failed', completed_at = ?2 WHERE user_id = ?1 AND id = ?3`,
    ).bind(userId, now, id).run()
    throw error
  }
  if (total === 0) {
    await env.DB.prepare(
      `UPDATE blog_newsletter_campaigns SET status = 'failed', completed_at = ?2 WHERE user_id = ?1 AND id = ?3`,
    ).bind(userId, now, id).run()
    throw new BlogError('newsletter_no_subscribers')
  }
  await env.DB.prepare(
    `UPDATE blog_newsletter_campaigns SET total = ?2 WHERE user_id = ?1 AND id = ?3`,
  ).bind(userId, total, id).run()
  return { id, subject, postId, status: 'queued', total, sent: 0, failed: 0, createdAt: now, completedAt: null }
}

async function refreshCampaign(db: D1Database, userId: string, campaignId: string, now: number): Promise<void> {
  const row = await db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM blog_newsletter_campaign_recipients WHERE user_id = ?1 AND campaign_id = ?2 AND status = 'sent') AS sent,
       (SELECT COUNT(*) FROM blog_newsletter_campaign_recipients WHERE user_id = ?1 AND campaign_id = ?2 AND status IN ('failed','skipped')) AS failed,
       (SELECT COUNT(*) FROM blog_newsletter_campaign_recipients WHERE user_id = ?1 AND campaign_id = ?2 AND status IN ('pending','sending')) AS pending`,
  ).bind(userId, campaignId).first<{ sent: number; failed: number; pending: number }>()
  await db.prepare(
    `UPDATE blog_newsletter_campaigns
        SET sent = ?2, failed = ?3, status = CASE WHEN ?4 = 0 THEN 'completed' ELSE 'sending' END,
            completed_at = CASE WHEN ?4 = 0 THEN ?5 ELSE NULL END
      WHERE user_id = ?1 AND id = ?6`,
  ).bind(userId, row?.sent ?? 0, row?.failed ?? 0, row?.pending ?? 0, now, campaignId).run()
}

export async function processNewsletterCampaigns(
  env: Env,
  now = Date.now(),
  campaignLimit = 5,
  recipientsPerCampaign = 10,
): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT id, user_id, subject, content FROM blog_newsletter_campaigns
      WHERE status IN ('queued','sending') ORDER BY created_at, id LIMIT ?1`,
  ).bind(Math.min(Math.max(campaignLimit, 1), 20)).all<{ id: string; user_id: string; subject: string; content: string }>()
  let sent = 0
  await env.DB.prepare(
    `UPDATE blog_newsletter_campaign_recipients SET status = 'pending', updated_at = ?1
      WHERE status = 'sending' AND updated_at < ?2`,
  ).bind(now, now - 5 * 60 * 1000).run()
  for (const row of results) {
    const context = await newsletterDeliveryContext(env, row.user_id)
    if (!context) {
      await env.DB.prepare(
        `UPDATE blog_newsletter_campaigns SET status = 'failed', completed_at = ?2 WHERE user_id = ?1 AND id = ?3`,
      ).bind(row.user_id, now, row.id).run()
      continue
    }
    await env.DB.prepare(
      `UPDATE blog_newsletter_campaign_recipients
          SET status = 'skipped', updated_at = ?2
        WHERE user_id = ?1 AND campaign_id = ?3 AND status = 'pending'
          AND EXISTS (
            SELECT 1 FROM blog_newsletter_subscribers s
             WHERE s.user_id = blog_newsletter_campaign_recipients.user_id
               AND s.id = blog_newsletter_campaign_recipients.subscriber_id AND s.status <> 'confirmed'
          )`,
    ).bind(row.user_id, now, row.id).run()
    const pending = await env.DB.prepare(
      `SELECT subscriber_id FROM blog_newsletter_campaign_recipients
        WHERE user_id = ?1 AND campaign_id = ?2 AND status = 'pending'
        ORDER BY subscriber_id LIMIT ?3`,
    ).bind(row.user_id, row.id, Math.min(Math.max(recipientsPerCampaign, 1), 50)).all<{ subscriber_id: string }>()
    if (pending.results.length === 0) {
      await refreshCampaign(env.DB, row.user_id, row.id, now)
      continue
    }
    for (const recipient of pending.results) {
      const unsubscribeToken = newNewsletterToken()
      const unsubscribeHash = await hashNewsletterToken(unsubscribeToken)
      const claimed = await env.DB.prepare(
        `UPDATE blog_newsletter_campaign_recipients
            SET status = 'sending', unsubscribe_token_hash = ?4, updated_at = ?5
          WHERE user_id = ?1 AND campaign_id = ?2 AND subscriber_id = ?3 AND status = 'pending'
          RETURNING email`,
      ).bind(row.user_id, row.id, recipient.subscriber_id, unsubscribeHash, now).first<{ email: string }>()
      if (!claimed) continue
      const unsubscribe = `${context.origin}/newsletter/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`
      try {
        await sendViaProvider(env, row.user_id, {
          to: claimed.email,
          from: context.from,
          subject: row.subject,
          text: `${row.content}\n\n${context.siteTitle}\n${unsubscribe}`,
          headers: {
            'List-Unsubscribe': `<${unsubscribe}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
          idempotencyKey: `newsletter:${row.id}:${recipient.subscriber_id}`,
        })
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE blog_newsletter_campaign_recipients SET status = 'sent', updated_at = ?2
              WHERE user_id = ?1 AND campaign_id = ?3 AND subscriber_id = ?4`,
          ).bind(row.user_id, now, row.id, recipient.subscriber_id),
          env.DB.prepare(
            `UPDATE blog_newsletter_subscribers SET last_sent_at = ?2, updated_at = ?2
              WHERE user_id = ?1 AND id = ?3`,
          ).bind(row.user_id, now, recipient.subscriber_id),
        ])
        sent += 1
      } catch (error) {
        console.warn('[inkstone] newsletter campaign send failed', errorLogContext(error))
        await env.DB.prepare(
          `UPDATE blog_newsletter_campaign_recipients SET status = 'failed', updated_at = ?2
            WHERE user_id = ?1 AND campaign_id = ?3 AND subscriber_id = ?4`,
        ).bind(row.user_id, now, row.id, recipient.subscriber_id).run()
      }
    }
    await refreshCampaign(env.DB, row.user_id, row.id, now)
  }
  return sent
}
