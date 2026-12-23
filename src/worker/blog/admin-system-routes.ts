import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { BlogSettingPatchSchema } from '@shared/blog/validation'
import { BLOG_SETTING_KEYS } from '@shared/blog/settings'
import { BLOG_COLLECTION_KINDS } from '@shared/blog/model'
import { listTaxonomy } from './taxonomy'
import { listPages } from './pages'
import { listCollectionItems } from './collections'
import { listBlogAudit, recordBlogAudit } from './audit-store'
import { loadBlogSettings, saveBlogSetting } from './settings-store'
import { listPostsNeedingRender } from './admin-store'
import { queryInt, userId } from './admin-route-utils'

export const blogAdminSystemRoutes = new Hono<AppBindings>()

function safePath(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw || raw.length > 300) throw ApiError.badRequest('A path is required')
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\u0000-\u001f]/.test(raw)) {
    throw ApiError.badRequest('Paths must be site-relative and start with a single slash')
  }
  return raw
}

blogAdminSystemRoutes.get('/redirects', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT from_slug, to_slug, status, created_at FROM blog_redirects
     WHERE user_id = ?1 ORDER BY created_at DESC`,
  ).bind(userId(c)).all<{ from_slug: string; to_slug: string; status: number; created_at: number }>()
  return c.json({
    items: results.map((row) => ({
      from: row.from_slug, to: row.to_slug, status: row.status, createdAt: row.created_at,
    })),
  })
})

blogAdminSystemRoutes.post('/redirects', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 16 * 1024)
  const from = safePath(payload.from)
  const to = safePath(payload.to)
  if (from === to) throw ApiError.badRequest('The source and target are identical')
  const status = payload.status === 302 ? 302 : 301
  await c.env.DB.prepare(
    `INSERT INTO blog_redirects (user_id, from_slug, to_slug, status, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(user_id, from_slug) DO UPDATE SET to_slug = excluded.to_slug, status = excluded.status`,
  ).bind(id, from, to, status, Date.now()).run()
  await recordBlogAudit(c.env.DB, id, 'redirect.save', 'redirect', from, { to, status })
  return c.json({ from, to, status, createdAt: Date.now() }, 201)
})

blogAdminSystemRoutes.delete('/redirects/:from', async (c) => {
  const id = userId(c)
  let raw: string
  try {
    raw = decodeURIComponent(c.req.param('from'))
  } catch {
    throw ApiError.badRequest('Invalid redirect path')
  }
  const from = safePath(raw)
  await c.env.DB.prepare(`DELETE FROM blog_redirects WHERE user_id = ?1 AND from_slug = ?2`).bind(id, from).run()
  await recordBlogAudit(c.env.DB, id, 'redirect.delete', 'redirect', from, {})
  return c.json({ ok: true })
})

blogAdminSystemRoutes.get('/audit', async (c) => {
  return c.json({ items: await listBlogAudit(c.env.DB, userId(c), queryInt(c, 'limit', 50, 1, 200)) })
})

blogAdminSystemRoutes.get('/tools/render-queue', async (c) => {
  return c.json({ items: await listPostsNeedingRender(c.env.DB, userId(c)) })
})

blogAdminSystemRoutes.post('/tools/purge', async (c) => {
  const id = userId(c)
  const origin = c.env.BLOG_PUBLIC_ORIGIN?.trim()
  const secret = c.env.BLOG_PURGE_SECRET?.trim()
  if (!origin || !secret) {
    return c.json({
      configured: false,
      purged: false,
      message: 'Set BLOG_PUBLIC_ORIGIN and BLOG_PURGE_SECRET to purge the public site cache.',
    })
  }
  let response: Response
  try {
    response = await fetch(`${origin.replace(/\/+$/, '')}/_blog/purge`, {
      method: 'POST',
      headers: { 'x-blog-purge-secret': secret, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
  } catch (error) {
    console.error('[blog-admin] purge request failed', error instanceof Error ? error.name : 'unknown')
    throw new ApiError(502, 'internal', 'The blog worker could not be reached')
  }
  if (!response.ok) {
    throw new ApiError(502, 'internal', `The blog worker rejected the purge (${response.status})`)
  }
  await recordBlogAudit(c.env.DB, id, 'tools.purge', 'site', origin, {})
  return c.json({ configured: true, purged: true })
})

blogAdminSystemRoutes.get('/export', async (c) => {
  const id = userId(c)
  const [settings, taxonomy, pages, collections] = await Promise.all([
    loadBlogSettings(c.env.DB, id),
    listTaxonomy(c.env.DB, id),
    listPages(c.env.DB, id),
    Promise.all(BLOG_COLLECTION_KINDS.map((kind) => listCollectionItems(c.env.DB, id, kind))),
  ])
  const { results: redirects } = await c.env.DB.prepare(
    `SELECT from_slug, to_slug, status, created_at FROM blog_redirects WHERE user_id = ?1 ORDER BY created_at`,
  ).bind(id).all<{ from_slug: string; to_slug: string; status: number; created_at: number }>()
  const { results: posts } = await c.env.DB.prepare(
    `SELECT id, note_id, slug, title, status, render_status, published_at, updated_at FROM blog_posts
     WHERE user_id = ?1 AND deleted_at IS NULL ORDER BY created_at`,
  ).bind(id).all<Record<string, unknown>>()
  return c.json({
    version: 1,
    exportedAt: Date.now(),
    settings,
    taxonomy,
    pages,
    collections: Object.fromEntries(collections.map((items) => [items[0]?.kind ?? 'empty', items])),
    redirects: redirects.map((row) => ({
      from: row.from_slug, to: row.to_slug, status: row.status, createdAt: row.created_at,
    })),
    posts,
  }, 200, { 'Content-Disposition': 'attachment; filename="inkstone-blog-export.json"' })
})

blogAdminSystemRoutes.post('/import', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 4 * 1024 * 1024)
  if (payload.version !== 1) throw ApiError.badRequest('Unsupported export version')
  const unsupported = [
    ...(payload.taxonomy && typeof payload.taxonomy === 'object' && Object.values(payload.taxonomy as Record<string, unknown>).some((items) => Array.isArray(items) && items.length > 0) ? ['taxonomy'] : []),
    ...(Array.isArray(payload.pages) && payload.pages.length > 0 ? ['pages'] : []),
    ...(payload.collections && typeof payload.collections === 'object' && Object.values(payload.collections as Record<string, unknown>).some((items) => Array.isArray(items) && items.length > 0) ? ['collections'] : []),
    ...(Array.isArray(payload.posts) && payload.posts.length > 0 ? ['posts'] : []),
  ]
  if (unsupported.length > 0) {
    throw ApiError.badRequest(`This import cannot restore: ${unsupported.join(', ')}. Export is a settings backup only.`)
  }
  let settingsCount = 0
  let redirectCount = 0
  let skipped = 0
  if (payload.settings && typeof payload.settings === 'object' && !Array.isArray(payload.settings)) {
    for (const [key, value] of Object.entries(payload.settings as Record<string, unknown>)) {
      if (!(BLOG_SETTING_KEYS as readonly string[]).includes(key)) {
        skipped += 1
        continue
      }
      const parsed = BlogSettingPatchSchema.safeParse({ key, value })
      if (!parsed.success) {
        skipped += 1
        continue
      }
      await saveBlogSetting(c.env.DB, id, parsed.data.key, parsed.data.value)
      settingsCount += 1
    }
  }
  if (Array.isArray(payload.redirects)) {
    for (const raw of payload.redirects.slice(0, 500)) {
      if (!raw || typeof raw !== 'object') continue
      const row = raw as Record<string, unknown>
      let from: string
      let to: string
      try {
        from = safePath(row.from)
        to = safePath(row.to)
      } catch {
        continue
      }
      if (from === to) continue
      await c.env.DB.prepare(
        `INSERT INTO blog_redirects (user_id, from_slug, to_slug, status, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(user_id, from_slug) DO UPDATE SET to_slug = excluded.to_slug, status = excluded.status`,
      ).bind(id, from, to, row.status === 302 ? 302 : 301, Date.now()).run()
      redirectCount += 1
    }
  }
  await recordBlogAudit(c.env.DB, id, 'tools.import', 'site', 'export', { settingsCount, redirectCount, skipped })
  return c.json({ ok: true, settings: settingsCount, redirects: redirectCount, skipped })
})

blogAdminSystemRoutes.get('/note-status', async (c) => {
  const id = userId(c)
  const [posts, pages] = await Promise.all([
    c.env.DB.prepare(
      `SELECT note_id AS noteId, status FROM blog_posts
       WHERE user_id = ?1 AND note_id <> '' AND deleted_at IS NULL`,
    ).bind(id).all<{ noteId: string; status: string }>(),
    c.env.DB.prepare(
      `SELECT note_id AS noteId FROM blog_pages
       WHERE user_id = ?1 AND note_id IS NOT NULL AND note_id <> '' AND published_at IS NOT NULL`,
    ).bind(id).all<{ noteId: string }>(),
  ])
  const rank: Record<string, number> = { published: 5, scheduled: 4, pending_snapshot: 3, draft: 2, withdrawn: 1 }
  const statuses = new Map<string, string>()
  for (const row of posts.results) {
    const current = statuses.get(row.noteId)
    if (!current || (rank[row.status] ?? 0) > (rank[current] ?? 0)) statuses.set(row.noteId, row.status)
  }
  for (const row of pages.results) statuses.set(row.noteId, 'published')
  return c.json({
    items: [...statuses].map(([noteId, status]) => ({ noteId, status })),
  })
})

blogAdminSystemRoutes.get('/account', async (c) => {
  const id = userId(c)
  const row = await c.env.DB.prepare(
    `SELECT id, username, name, avatar_url, role, created_at, last_seen_at FROM users WHERE id = ?1`,
  ).bind(id).first<{ id: string; username: string; name: string; avatar_url: string; role: string; created_at: number; last_seen_at: number }>()
  if (!row) throw ApiError.notFound('Account not found')
  const settings = await loadBlogSettings(c.env.DB, id)
  return c.json({
    id: row.id,
    username: row.username,
    name: row.name,
    avatarUrl: row.avatar_url,
    role: row.role,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    profile: settings.profile,
  })
})

blogAdminSystemRoutes.patch('/account', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 32 * 1024)
  const name = typeof payload.name === 'string' ? payload.name.trim().slice(0, 120) : undefined
  const avatarUrl = typeof payload.avatarUrl === 'string' ? payload.avatarUrl.trim().slice(0, 500) : undefined
  if (avatarUrl && !/^https?:\/\//i.test(avatarUrl) && !(avatarUrl.startsWith('/') && !avatarUrl.startsWith('//') && !avatarUrl.includes('\\'))) {
    throw ApiError.badRequest('The avatar must be an http(s) URL')
  }
  const settings = await loadBlogSettings(c.env.DB, id)
  const profile = { ...(settings.profile as Record<string, unknown>) }
  if (typeof payload.bio === 'string') profile.bio = payload.bio.slice(0, 2_000)
  if (typeof payload.email === 'string') profile.email = payload.email.trim().slice(0, 200)
  if (typeof payload.location === 'string') profile.location = payload.location.trim().slice(0, 120)
  if (Array.isArray(payload.links)) {
    profile.links = payload.links
      .slice(0, 12)
      .filter((link): link is { label: string; url: string } => Boolean(link) && typeof link === 'object')
      .map((link) => ({
        label: String((link as { label?: unknown }).label ?? '').trim().slice(0, 80),
        url: String((link as { url?: unknown }).url ?? '').trim().slice(0, 500),
      }))
      .filter((link) => {
        if (!link.url) return false
        if (link.url.startsWith('/')) return !link.url.startsWith('//') && !link.url.includes('\\')
        try {
          const protocol = new URL(link.url).protocol
          return protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:'
        } catch {
          return false
        }
      })
  }
  if (name !== undefined) {
    await c.env.DB.prepare(`UPDATE users SET name = ?2 WHERE id = ?1`).bind(id, name).run()
    profile.name = name
  }
  if (avatarUrl !== undefined) {
    await c.env.DB.prepare(`UPDATE users SET avatar_url = ?2 WHERE id = ?1`).bind(id, avatarUrl).run()
    profile.avatar = avatarUrl
  }
  await saveBlogSetting(c.env.DB, id, 'profile', profile)
  await recordBlogAudit(c.env.DB, id, 'account.update', 'user', id, {})
  return c.json({ ok: true })
})
