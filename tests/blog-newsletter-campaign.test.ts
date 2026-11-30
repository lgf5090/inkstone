// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initializeDatabase } from '../src/worker/db/schema'
import type { Env } from '../src/worker/env'
import { createNewsletterCampaign, listNewsletterCampaigns, processNewsletterCampaigns } from '../src/worker/blog/newsletter-campaign'
import { deleteNewsletterSubscriber } from '../src/worker/blog/newsletter'
import { blogPublicRoutes } from '../src/worker/blog/public-routes'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'owner-1'
const NOW = 1_790_000_000_000

async function installed() {
  const sqlite = new DatabaseSync(':memory:')
  const db = makeD1(sqlite) as unknown as D1Database
  await initializeDatabase({ DB: db } as unknown as Env)
  sqlite.exec(`
    INSERT INTO users (id, username, password_hash, login, role, created_at, last_seen_at)
      VALUES ('${USER}', 'owner', 'hash', 'owner', 'owner', 1, 1);
    INSERT INTO email_accounts (id, user_id, address, address_normalized, display_name, settings, created_at, updated_at)
      VALUES ('account-1', '${USER}', 'news@example.com', 'news@example.com', 'News', '{}', 1, 1);
    INSERT INTO blog_newsletter_subscribers
      (id, user_id, email, email_normalized, status, source, confirm_token_hash, unsubscribe_token_hash, created_at, updated_at, confirmed_at)
    VALUES ('sub-1', '${USER}', 'one@example.com', 'one@example.com', 'confirmed', 'footer', '', 'old-one', 1, 1, 1),
           ('sub-2', '${USER}', 'two@example.com', 'two@example.com', 'confirmed', 'footer', '', 'old-two', 1, 1, 1),
           ('sub-3', '${USER}', 'pending@example.com', 'pending@example.com', 'pending', 'footer', '', 'old-three', 1, 1, NULL);
  `)
  const send = vi.fn(async (_message: unknown) => ({ messageId: 'message-1' }))
  const env = {
    DB: db,
    EMAIL: { send },
    BLOG_PROXY_KEY: 'proxy-key',
    BLOG_PUBLIC_ORIGIN: 'https://blog.example',
  } as unknown as Env
  const app = new Hono()
  app.onError((error, c) => c.json({ error: { message: error.message } }, ((error as { status?: number }).status ?? 500) as 400))
  app.route('/api/blog', blogPublicRoutes)
  return { sqlite, db, env, send, app }
}

describe('newsletter campaigns', () => {
  let ctx: Awaited<ReturnType<typeof installed>>

  beforeEach(async () => {
    ctx = await installed()
  })

  it('queues confirmed subscribers, sends bounded batches and accepts campaign unsubscribe tokens', async () => {
    const campaign = await createNewsletterCampaign(ctx.env, USER, { subject: 'New article', content: 'Read the latest post.' }, NOW)
    expect(campaign).toMatchObject({ status: 'queued', total: 2, sent: 0, failed: 0 })
    expect((await listNewsletterCampaigns(ctx.db, USER))[0]).toMatchObject({ id: campaign.id, total: 2 })

    await expect(processNewsletterCampaigns(ctx.env, NOW + 1, 1, 1)).resolves.toBe(1)
    await expect(processNewsletterCampaigns(ctx.env, NOW + 2, 1, 1)).resolves.toBe(1)
    await expect(processNewsletterCampaigns(ctx.env, NOW + 3, 1, 1)).resolves.toBe(0)

    expect(ctx.send).toHaveBeenCalledTimes(2)
    const firstMessage = ctx.send.mock.calls[0]![0] as { subject: string; text: string; headers: Record<string, string> }
    expect(firstMessage.subject).toBe('New article')
    expect(firstMessage.text).toContain('Read the latest post.')
    expect(firstMessage.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    const token = new URL(firstMessage.headers['List-Unsubscribe']!.slice(1, -1)).searchParams.get('token')!
    const response = await ctx.app.fetch(new Request(
      `http://localhost/api/blog/newsletter/unsubscribe?token=${encodeURIComponent(token)}`,
      { method: 'POST', headers: { 'x-blog-proxy-key': 'proxy-key' } },
    ), ctx.env)
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'unsubscribed', already: false })
    expect(ctx.sqlite.prepare("SELECT status FROM blog_newsletter_subscribers WHERE id = 'sub-1'").get()).toEqual({ status: 'unsubscribed' })
    expect(ctx.sqlite.prepare("SELECT status FROM blog_newsletter_subscribers WHERE id = 'sub-2'").get()).toEqual({ status: 'confirmed' })
    expect((await listNewsletterCampaigns(ctx.db, USER))[0]).toMatchObject({ status: 'completed', sent: 2, failed: 0 })
  })

  it('refuses an empty audience and records the failed campaign honestly', async () => {
    ctx.sqlite.prepare("UPDATE blog_newsletter_subscribers SET status = 'pending' WHERE status = 'confirmed'").run()
    await expect(createNewsletterCampaign(ctx.env, USER, { subject: 'No audience', content: 'Nobody is confirmed.' }, NOW))
      .rejects.toMatchObject({ name: 'BlogError', code: 'newsletter_no_subscribers' })
    expect((await listNewsletterCampaigns(ctx.db, USER))[0]).toMatchObject({ status: 'failed', total: 0 })
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it('recovers a sending claim left behind by an interrupted worker', async () => {
    await createNewsletterCampaign(ctx.env, USER, { subject: 'Recovered', content: 'Retry safely.' }, NOW)
    ctx.sqlite.prepare("UPDATE blog_newsletter_campaign_recipients SET status = 'sending', updated_at = ?").run(NOW - 600_000)
    ctx.sqlite.prepare("UPDATE blog_newsletter_campaigns SET status = 'sending'").run()
    await expect(processNewsletterCampaigns(ctx.env, NOW, 1, 10)).resolves.toBe(2)
    expect((await listNewsletterCampaigns(ctx.db, USER))[0]).toMatchObject({ status: 'completed', sent: 2 })
  })

  it('deletes a subscriber and their campaign recipient rows', async () => {
    await createNewsletterCampaign(ctx.env, USER, { subject: 'New article', content: 'Body' }, NOW)
    await deleteNewsletterSubscriber(ctx.db, USER, 'sub-1')
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS total FROM blog_newsletter_subscribers WHERE id = 'sub-1'").get()).toEqual({ total: 0 })
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS total FROM blog_newsletter_campaign_recipients WHERE subscriber_id = 'sub-1'").get()).toEqual({ total: 0 })
  })
})
