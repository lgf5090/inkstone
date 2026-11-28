import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { isNavId } from '@shared/nav/model'
import { NavArchiveSchema, NavHighlightSchema } from '@shared/nav/validation'
import { NavStore } from './store'
import { hiddenCategories, rowToLink } from './selectors'
import { parseUnlockTokens, resolveUnlockedCategoryIds } from './access'
import { withNavWriteLease } from './lease'
import { addNavHighlight, captureNavArchive, deleteNavHighlight, findNavHighlightLink, readNavArchive } from './archives'

function userId(c: Context<AppBindings>): string {
  const id = c.get('userId') ?? c.get('user')?.id
  if (!id) throw ApiError.unauthenticated()
  return id
}

async function visibleLink(c: Context<AppBindings>, nav: NavStore, id: string) {
  if (!isNavId(id)) throw ApiError.badRequest('Invalid link id')
  const row = await nav.linkRow(id)
  const unlocked = await resolveUnlockedCategoryIds(c.env.DB, userId(c), parseUnlockTokens(c.req.header('x-nav-unlocks')))
  if (!row || hiddenCategories(await nav.categories(), unlocked).has(row.category_id)) throw ApiError.notFound('Link not found')
  return row
}

export const navArchiveRoutes = new Hono<AppBindings>()
navArchiveRoutes.post('/archive', requireAuth, withNavWriteLease, async (c) => {
  const parsed = NavArchiveSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw ApiError.badRequest('Invalid link')
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-archive:${userId(c)}`, maxAttempts: 10, windowMs: 60 * 60_000 },
  ]))
  const nav = new NavStore(c.env.DB, userId(c))
  const row = await visibleLink(c, nav, parsed.data.linkId)
  return c.json({ archive: await captureNavArchive(c.env, userId(c), rowToLink(row)) }, 200, { 'Cache-Control': 'no-store' })
})
navArchiveRoutes.get('/archive/:linkId', requireAuth, withNavWriteLease, async (c) => {
  const nav = new NavStore(c.env.DB, userId(c))
  await visibleLink(c, nav, c.req.param('linkId'))
  const archive = await readNavArchive(c.env, userId(c), c.req.param('linkId'))
  if (!archive) throw ApiError.notFound('Archive not found')
  return c.json({ archive }, 200, { 'Cache-Control': 'no-store' })
})
navArchiveRoutes.post('/highlights', requireAuth, withNavWriteLease, async (c) => {
  const parsed = NavHighlightSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw ApiError.badRequest('Invalid highlight')
  const nav = new NavStore(c.env.DB, userId(c))
  await visibleLink(c, nav, parsed.data.linkId)
  return c.json({ highlight: await addNavHighlight(c.env.DB, userId(c), parsed.data.linkId, parsed.data.quote, parsed.data.note) }, 201)
})
navArchiveRoutes.delete('/highlights/:id', requireAuth, withNavWriteLease, async (c) => {
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.badRequest('Invalid highlight id')
  const nav = new NavStore(c.env.DB, userId(c))
  const linkId = await findNavHighlightLink(c.env.DB, userId(c), id)
  if (!linkId) throw ApiError.notFound('Highlight not found')
  await visibleLink(c, nav, linkId)
  await deleteNavHighlight(c.env.DB, userId(c), id)
  return c.json({ ok: true })
})
