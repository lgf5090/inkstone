import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { isNavId, type NavLink } from '@shared/nav/model'
import { NavCollectionInputSchema } from '@shared/nav/validation'
import { NavStore } from './store'
import { hiddenCategories } from './selectors'
import { parseUnlockTokens, resolveUnlockedCategoryIds } from './access'
import { withNavWriteLease } from './lease'
import { deleteNavCollection, findPublicNavCollection, listNavCollections, saveNavCollection } from './collection-store'

function userId(c: Context<AppBindings>): string {
  const id = c.get('userId') ?? c.get('user')?.id
  if (!id) throw ApiError.unauthenticated()
  return id
}

async function assertPublishable(c: Context<AppBindings>, categoryId: string): Promise<void> {
  const nav = new NavStore(c.env.DB, userId(c))
  const unlocked = await resolveUnlockedCategoryIds(c.env.DB, userId(c), parseUnlockTokens(c.req.header('x-nav-unlocks')))
  const category = await nav.category(categoryId)
  if (!category || hiddenCategories(await nav.categories(), unlocked).has(categoryId)) throw ApiError.notFound('Category not found')
}

export const navCollectionRoutes = new Hono<AppBindings>()
navCollectionRoutes.get('/collections', requireAuth, withNavWriteLease, async (c) => c.json({ collections: await listNavCollections(c.env.DB, userId(c)) }))
navCollectionRoutes.post('/collections', requireAuth, withNavWriteLease, async (c) => {
  const parsed = NavCollectionInputSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw ApiError.badRequest('Invalid collection')
  await assertPublishable(c, parsed.data.categoryId)
  return c.json({ collection: await saveNavCollection(c.env.DB, userId(c), parsed.data) }, 201)
})
navCollectionRoutes.put('/collections/:id', requireAuth, withNavWriteLease, async (c) => {
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.badRequest('Invalid collection id')
  const parsed = NavCollectionInputSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw ApiError.badRequest('Invalid collection')
  await assertPublishable(c, parsed.data.categoryId)
  return c.json({ collection: await saveNavCollection(c.env.DB, userId(c), parsed.data, id) })
})
navCollectionRoutes.delete('/collections/:id', requireAuth, withNavWriteLease, async (c) => {
  await deleteNavCollection(c.env.DB, userId(c), c.req.param('id'))
  return c.json({ ok: true })
})

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function escapeXml(value: string): string {
  return escapeHtml(value).replaceAll('\u0000', '').replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f]/g, '')
}

function publicHeaders(cache: 'public' | 'private' = 'public'): Record<string, string> {
  return {
    'Cache-Control': cache === 'public' ? 'public, max-age=60' : 'no-store',
    'Content-Type': 'text/html; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
  }
}

function collectionHtml(title: string, description: string, links: NavLink[]): string {
  const items = links.map((link) => `<li><a href="${escapeHtml(link.url)}" rel="noopener noreferrer">${escapeHtml(link.title)}</a>${link.description ? `<p>${escapeHtml(link.description)}</p>` : ''}</li>`).join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{margin:0;background:#f7f5f1;color:#24211d;font:15px/1.6 system-ui,sans-serif}main{max-width:960px;margin:auto;padding:40px 20px}h1{margin:0 0 8px}header{margin-bottom:28px}ul{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,240px),1fr));gap:12px}li{border:1px solid #ded9d0;border-radius:12px;padding:16px;background:#fffdfa}a{color:#7652d8;font-weight:600;text-decoration:none}p{color:#6f685f;margin:6px 0 0}@media(prefers-color-scheme:dark){body{background:#181614;color:#eee9e1}li{background:#211e1b;border-color:#39342e}a{color:#b9a4ff}p{color:#aaa197}}</style></head><body><main><header><h1>${escapeHtml(title)}</h1>${description ? `<p>${escapeHtml(description)}</p>` : ''}</header><ul>${items}</ul></main></body></html>`
}

export const navPublicCollectionRoutes = new Hono<AppBindings>()
navPublicCollectionRoutes.get('/:slug/rss.xml', async (c) => {
  const result = await findPublicNavCollection(c.env.DB, c.req.param('slug'))
  if (!result) return c.text('Not found', 404, { 'Cache-Control': 'no-store' })
  const origin = new URL(c.req.url).origin
  const items = result.links.map((link) => `<item><title>${escapeXml(link.title)}</title><link>${escapeXml(link.url)}</link><guid>${escapeXml(link.url)}</guid>${link.description ? `<description>${escapeXml(link.description)}</description>` : ''}<pubDate>${new Date(link.createdAt).toUTCString()}</pubDate></item>`).join('')
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${escapeXml(result.collection.title)}</title><link>${escapeXml(`${origin}/nav-collections/${result.collection.slug}`)}</link><description>${escapeXml(result.collection.description)}</description>${items}</channel></rss>`
  return c.body(xml, 200, { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=60', 'X-Content-Type-Options': 'nosniff' })
})
navPublicCollectionRoutes.get('/:slug', async (c) => {
  const result = await findPublicNavCollection(c.env.DB, c.req.param('slug'))
  if (!result) return c.text('Not found', 404, publicHeaders('private'))
  return c.body(collectionHtml(result.collection.title, result.collection.description, result.links), 200, publicHeaders())
})
