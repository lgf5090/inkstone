import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requestClientIp } from '../lib/request'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { sha256Hex } from '../lib/encoding'
import { publicBlogSite } from '@shared/blog/settings'
import { blogOwnerUserId } from './settings-store'
import { sanitizeBlogHtml } from './sanitize'
import { BLOG_VISITOR_COOKIE, validVisitorId } from './engagement'

export async function ownerId(c: Context<AppBindings>): Promise<string> {
  const id = await blogOwnerUserId(c.env.DB)
  if (!id) throw ApiError.notFound('The blog owner has not been configured')
  return id
}

export function publicSite(settings: Parameters<typeof publicBlogSite>[0], counts: Parameters<typeof publicBlogSite>[1]) {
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
export function pageQuery(c: Context<AppBindings>): { page: number; limit: number; pageValid: boolean } {
  const rawPage = c.req.query('page')
  const page = rawPage === undefined || rawPage === '' ? 1 : Number(rawPage)
  const rawLimit = Number(c.req.query('limit') ?? '10')
  return {
    page: Number.isSafeInteger(page) && page >= 1 ? page : 0,
    limit: Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.trunc(rawLimit))) : 10,
    pageValid: Number.isSafeInteger(page) && page >= 1,
  }
}

export function emptyPage(limit: number) {
  return { items: [], page: 0, limit, total: 0, nextCursor: null }
}

export function visitorOf(c: Context<AppBindings>): string | null {
  return validVisitorId(c.req.header('x-blog-visitor'))
    ?? validVisitorId(getCookie(c, BLOG_VISITOR_COOKIE))
}

export async function guardNewsletter(c: Context<AppBindings>, action: string, maxAttempts = 8): Promise<void> {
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
export function aliasTarget(row: { slug: string; permalink: string }, permalinkEnabled: boolean): string {
  if (permalinkEnabled && row.permalink) {
    const path = row.permalink.trim().replace(/^\/+|\/+$/g, '')
    if (path && !path.includes('..')) return '/' + path.split('/').map(encodeURIComponent).join('/')
  }
  return `/posts/${encodeURIComponent(row.slug)}`
}

