import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { sha256Hex } from '../lib/encoding'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { isNavId, normalizeLinkUrl } from '@shared/nav/model'
import { NavLinkCreateSchema, NavLinkPatchSchema } from '@shared/nav/validation'
import { NavStore } from './store'
import { categoriesBehindLock, hiddenCategories } from './selectors'
import { withNavWriteLease } from './lease'
import { createNavApiToken, findNavApiToken, listNavApiTokens, NAV_API_TOKEN_TOUCH_INTERVAL_MS, revokeNavApiToken, touchNavApiToken } from './api-token-store'

function userId(c: Context<AppBindings>): string {
  const id = c.get('userId') ?? c.get('user')?.id
  if (!id) throw ApiError.unauthenticated()
  return id
}

export const navTokenRoutes = new Hono<AppBindings>()
navTokenRoutes.get('/tokens', requireAuth, withNavWriteLease, async (c) => {
  const tokens = await listNavApiTokens(c.env.DB, userId(c))
  return c.json({ tokens: tokens.map((token) => ({ id: token.id, name: token.name, createdAt: token.created_at, lastUsedAt: token.last_used_at })) })
})
navTokenRoutes.post('/tokens', requireAuth, withNavWriteLease, async (c) => {
  const raw: unknown = await c.req.json().catch(() => null)
  const name = raw && typeof raw === 'object' && 'name' in raw && typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : ''
  if (!name) throw ApiError.badRequest('A token name is required')
  const { token, tokenInfo } = await createNavApiToken(c.env.DB, userId(c), name)
  return c.json({ token, tokenInfo: { id: tokenInfo.id, name: tokenInfo.name, createdAt: tokenInfo.created_at, lastUsedAt: null } }, 201)
})
navTokenRoutes.delete('/tokens/:id', requireAuth, withNavWriteLease, async (c) => {
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.badRequest('Invalid token id')
  await revokeNavApiToken(c.env.DB, userId(c), id)
  return c.json({ ok: true })
})

async function authenticateToken(c: Context<AppBindings>, next: () => Promise<void>): Promise<void> {
  const header = c.req.header('authorization') ?? ''
  if (!header.startsWith('Bearer ') || header.length > 160) throw ApiError.unauthenticated()
  const token = header.slice(7)
  const hash = await sha256Hex(token)
  const row = await findNavApiToken(c.env.DB, hash)
  if (!row) throw ApiError.unauthenticated()
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-api-token:${row.id}`, maxAttempts: 600, windowMs: 60_000 },
  ]))
  c.set('userId', row.user_id)
  c.set('user', { id: row.user_id, username: 'api-token', login: 'api-token', name: 'API token', avatarUrl: '', role: 'member', createdAt: 0, settingsRaw: '{}' })
  if (row.last_used_at === null || Date.now() - row.last_used_at >= NAV_API_TOKEN_TOUCH_INTERVAL_MS) {
    await touchNavApiToken(c.env.DB, row.user_id, row.id)
  }
  await next()
}

function pageOffset(raw: string | undefined): number {
  const value = Number(raw ?? 0)
  if (!Number.isSafeInteger(value) || value < 0) throw ApiError.badRequest('Invalid pagination offset')
  return value
}

export const navPublicApiRoutes = new Hono<AppBindings>()
navPublicApiRoutes.use('*', authenticateToken)
navPublicApiRoutes.use('*', withNavWriteLease)
navPublicApiRoutes.get('/categories', async (c) => {
  const categories = await new NavStore(c.env.DB, userId(c)).categories()
  const behind = categoriesBehindLock(categories, new Set())
  return c.json({ categories: categories.filter((category) => !behind.has(category.id)) }, 200, { 'Cache-Control': 'no-store' })
})
navPublicApiRoutes.get('/links', async (c) => {
  const query = (c.req.query('q') ?? '').slice(0, 500)
  const categoryId = c.req.query('categoryId') ?? null
  if (categoryId && !isNavId(categoryId)) throw ApiError.badRequest('Invalid category id')
  const result = await new NavStore(c.env.DB, userId(c)).search(new Set(), query, categoryId, false, pageOffset(c.req.query('offset')))
  return c.json(result, 200, { 'Cache-Control': 'no-store' })
})
navPublicApiRoutes.post('/links', async (c) => {
  const nav = new NavStore(c.env.DB, userId(c))
  const hidden = hiddenCategories(await nav.categories(), new Set())
  const parsed = NavLinkCreateSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw ApiError.badRequest('Invalid link')
  if (hidden.has(parsed.data.categoryId)) throw ApiError.notFound('Category not found')
  const url = normalizeLinkUrl(parsed.data.url)
  if (!url) throw ApiError.badRequest('Unsupported url')
  const link = await nav.createLink({
    id: parsed.data.id,
    title: parsed.data.title,
    url,
    icon: parsed.data.icon ?? null,
    description: parsed.data.description ?? null,
    categoryId: parsed.data.categoryId,
    tags: parsed.data.tags,
    pinned: parsed.data.pinned === true,
  })
  return c.json({ link }, 201)
})
navPublicApiRoutes.patch('/links/:id', async (c) => {
  const nav = new NavStore(c.env.DB, userId(c))
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.badRequest('Invalid link id')
  const hidden = hiddenCategories(await nav.categories(), new Set())
  const existing = await nav.linkRow(id)
  if (!existing || hidden.has(existing.category_id)) throw ApiError.notFound('Link not found')
  const parsed = NavLinkPatchSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw ApiError.badRequest('Invalid link')
  if (parsed.data.categoryId && hidden.has(parsed.data.categoryId)) throw ApiError.notFound('Category not found')
  const patch: Parameters<NavStore['updateLink']>[1] = { ...parsed.data }
  if (parsed.data.url !== undefined) {
    const url = normalizeLinkUrl(parsed.data.url)
    if (!url) throw ApiError.badRequest('Unsupported url')
    patch.url = url
  }
  return c.json({ link: await nav.updateLink(id, patch) })
})
navPublicApiRoutes.delete('/links/:id', async (c) => {
  const nav = new NavStore(c.env.DB, userId(c))
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.badRequest('Invalid link id')
  const hidden = hiddenCategories(await nav.categories(), new Set())
  const existing = await nav.linkRow(id)
  if (!existing || hidden.has(existing.category_id)) throw ApiError.notFound('Link not found')
  await nav.deleteLink(id)
  return c.json({ ok: true })
})
