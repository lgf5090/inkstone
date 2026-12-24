import { Hono, type Context } from 'hono'
import type { ZodType } from 'zod'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { requestClientIp } from '../lib/request'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import {
  NavCategoryCreateSchema,
  NavCategoryDeleteSchema,
  NavCategoryPatchSchema,
  NavImportSchema,
  NavLinkCreateSchema,
  NavLinkPatchSchema,
  NavOrderSchema,
  NavCategoryOrderBatchSchema,
  NavTrashRestoreSchema,
  NavUnlockSchema,
  NavVisitsSchema,
  NavBatchSchema,
  NavAiSettingsSchema,
  NavDisplaySettingsSchema,
  NavSearchSettingsSchema,
  NavWebdavSettingsPutSchema,
} from '@shared/nav/validation'
import { NAV_LIMITS, isNavId, normalizeLinkUrl, normalizeNavTag, semanticUrlKey } from '@shared/nav/model'
import { NavStore } from './store'
import { navDuplicateGroups } from './duplicates'
import { hiddenCategories } from './selectors'
import { withNavWriteLease } from './lease'
import {
  clearCategoryUnlocks,
  clearUnlockFailures,
  createCategoryUnlock,
  newCategoryPasswordHash,
  parseUnlockTokens,
  passwordModeOf,
  reserveUnlockAttempt,
  resolveUnlockedCategoryIds,
  verifyCategoryPassword,
  type NavCategoryRow,
} from './access'

export const navDataRoutes = new Hono<AppBindings>()

navDataRoutes.use('*', requireAuth)
navDataRoutes.use('*', async (c, next) => {
  const path = c.req.path
  if (path === '/api/nav' || path.startsWith('/api/nav/categories') || path.startsWith('/api/nav/links') || path === '/api/nav/visits' || path === '/api/nav/import' || path === '/api/nav/trash' || path.startsWith('/api/nav/trash/')) {
    await withNavWriteLease(c, next)
    return
  }
  await next()
})

function userId(c: Context<AppBindings>): string {
  const id = c.get('userId') ?? c.get('user')?.id
  if (!id) throw ApiError.unauthenticated()
  return id
}

function store(c: Context<AppBindings>): NavStore {
  return new NavStore(c.env.DB, userId(c))
}

async function body<T>(c: Context<AppBindings>, parse: (raw: unknown) => T): Promise<T> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  return parse(raw)
}

function zod<T>(schema: ZodType<T>) {
  return (raw: unknown): T => {
    const result = schema.safeParse(raw)
    if (!result.success) {
      const issue = result.error.issues[0]
      const path = issue?.path.map(String).join('.') ?? ''
      throw ApiError.badRequest(issue ? `${path}: ${issue.message}` : 'Validation failed')
    }
    return result.data
  }
}

async function unlocked(c: Context<AppBindings>): Promise<Set<string>> {
  return resolveUnlockedCategoryIds(c.env.DB, userId(c), parseUnlockTokens(c.req.header('x-nav-unlocks')))
}

async function passwordFields(
  c: Context<AppBindings>,
  input: { passwordMode?: 'none' | 'custom' | 'default'; password?: string },
  existing?: NavCategoryRow | null,
): Promise<{ passwordHash: string | null; useDefaultPassword: boolean }> {
  if (input.passwordMode === 'default') {
    if (!c.env.NAV_DEFAULT_CATEGORY_PASSWORD) {
      throw new ApiError(400, 'nav_default_password_not_configured', 'The server has no default category password configured')
    }
    return { passwordHash: null, useDefaultPassword: true }
  }
  if (input.passwordMode === 'custom') {
    if (input.password) return { passwordHash: await newCategoryPasswordHash(input.password), useDefaultPassword: false }
    if (existing?.password_hash && !existing.use_default_password) {
      return { passwordHash: existing.password_hash, useDefaultPassword: false }
    }
    throw ApiError.badRequest('A category password is required')
  }
  return { passwordHash: null, useDefaultPassword: false }
}

/**
 * The folder a bookmark lands in when the file named none this account has.
 *
 * It is found by its reserved name rather than "whatever comes first", so the reader can always say where
 * the stray entries went — which is also what the import answer reports them under.
 */
async function sentinelCategory(nav: NavStore, name = 'Uncategorized'): Promise<string> {
  const categories = await nav.categories()
  const found = categories.find((category) => category.name === name && !category.parentId)
  if (found) return found.id
  const created = await nav.createCategory({
    name,
    icon: 'folder',
    parentId: null,
    passwordHash: null,
    useDefaultPassword: false,
  })
  return created.id
}

function pageOffset(raw: string | undefined): number {
  const value = Number(raw ?? 0)
  if (!Number.isSafeInteger(value) || value < 0) throw ApiError.badRequest('Invalid pagination offset')
  return value
}

navDataRoutes.get('/', async (c) => {
  const nav = store(c)
  const offset = pageOffset(c.req.query('offset'))
  const data = await nav.bootstrap(await unlocked(c), offset)
  const visible = new Set(data.links.map((link) => link.id))
  data.visits = Object.fromEntries(Object.entries(data.visits).filter(([id]) => visible.has(id)))
  return c.json(data)
})

navDataRoutes.get('/search', async (c) => {
  const nav = store(c)
  const query = (c.req.query('q') ?? '').slice(0, 500)
  const categoryId = c.req.query('categoryId') ?? null
  if (categoryId && !isNavId(categoryId)) throw ApiError.badRequest('Invalid category id')
  const includeChildren = c.req.query('includeChildren') === '1'
  const rawTag = c.req.query('tag') ?? ''
  if (rawTag.length > NAV_LIMITS.tagLength) throw ApiError.badRequest('Invalid tag')
  const tag = rawTag ? normalizeNavTag(rawTag) : null
  const offset = pageOffset(c.req.query('offset'))
  return c.json(await nav.search(await unlocked(c), query, categoryId, includeChildren, offset, tag))
})

navDataRoutes.get('/duplicates', async (c) => {
  return c.json({ groups: await navDuplicateGroups(store(c), await unlocked(c)) }, 200, { 'Cache-Control': 'no-store' })
})

navDataRoutes.get('/links/duplicate', async (c) => {
  const nav = store(c)
  const url = normalizeLinkUrl(c.req.query('url') ?? '')
  if (!url) throw ApiError.badRequest('Unsupported url')
  return c.json({ link: await nav.findDuplicateLink(url, await hiddenFor(c, nav)) }, 200, { 'Cache-Control': 'no-store' })
})

navDataRoutes.get('/trash', async (c) => {
  const nav = store(c)
  const hidden = await hiddenFor(c, nav)
  const entries = (await nav.trash()).filter((entry) => !hidden.has(entry.link.categoryId))
  return c.json({ entries }, 200, { 'Cache-Control': 'no-store' })
})

navDataRoutes.post('/trash/:id/restore', async (c) => {
  const nav = store(c)
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.badRequest('Invalid link id')
  const input = await body(c, zod(NavTrashRestoreSchema))
  const hidden = await hiddenFor(c, nav)
  const entry = (await nav.trash()).find((item) => item.link.id === id)
  if (!entry || hidden.has(entry.link.categoryId) || (input.fallbackCategoryId && hidden.has(input.fallbackCategoryId))) throw ApiError.notFound('Trashed link not found')
  return c.json({ link: await nav.restoreTrash(id, input.fallbackCategoryId) })
})

navDataRoutes.delete('/trash/:id', async (c) => {
  const nav = store(c)
  const id = c.req.param('id')
  if (!isNavId(id)) throw ApiError.badRequest('Invalid link id')
  const hidden = await hiddenFor(c, nav)
  const entry = (await nav.trash()).find((item) => item.link.id === id)
  if (!entry || hidden.has(entry.link.categoryId)) throw ApiError.notFound('Trashed link not found')
  await nav.purgeTrash(id)
  return c.json({ ok: true })
})

navDataRoutes.post('/categories', async (c) => {
  const nav = store(c)
  const input = await body(c, zod(NavCategoryCreateSchema))
  // Filing a folder inside a locked one is a write into the lock's scope, and since those rows no longer
  // reach the client at all it would also be a write the reader could never see or undo.
  if (input.parentId && (await hiddenFor(c, nav)).has(input.parentId)) throw ApiError.notFound('Category not found')
  if ((await nav.categories()).length >= NAV_LIMITS.categories) {
    throw new ApiError(409, 'conflict', `This account already holds the maximum of ${NAV_LIMITS.categories} categories`)
  }
  const password = await passwordFields(c, input)
  const category = await nav.createCategory({
    id: input.id,
    name: input.name,
    icon: input.icon,
    parentId: input.parentId ?? null,
    passwordHash: password.passwordHash,
    useDefaultPassword: password.useDefaultPassword,
    sortOrder: input.sortOrder,
  })
  return c.json({ category })
})

navDataRoutes.patch('/categories/:id', async (c) => {
  const nav = store(c)
  const id = c.req.param('id')
  const input = await body(c, zod(NavCategoryPatchSchema))
  const existing = await nav.category(id)
  if (!existing) throw ApiError.notFound('Category not found')
  // Renaming a protected folder discloses nothing its name was not already doing, but changing its password
  // mode is the lock itself — so that one patch, and only that one, has to prove the key. Without this the
  // whole feature is bypassable by anyone holding the session: `passwordMode:'none'` and the folder is open.
  if (input.passwordMode !== undefined && (await hiddenFor(c, nav)).has(id)) throw ApiError.notFound('Category not found')
  const patch: Parameters<NavStore['updateCategory']>[1] = {}
  if (input.name !== undefined) patch.name = input.name
  if (input.icon !== undefined) patch.icon = input.icon
  if (input.passwordMode !== undefined) {
    const password = await passwordFields(c, input, existing)
    patch.passwordHash = password.passwordHash
    patch.useDefaultPassword = password.useDefaultPassword
    if (input.passwordMode !== passwordModeOf(existing) || input.password) {
      await clearCategoryUnlocks(c.env.DB, userId(c), id)
    }
  }
  const category = await nav.updateCategory(id, patch)
  return c.json({ category })
})

navDataRoutes.delete('/categories/:id', async (c) => {
  const nav = store(c)
  const input = await body(c, zod(NavCategoryDeleteSchema))
  const id = c.req.param('id')
  const hidden = await hiddenFor(c, nav)
  // Deleting a locked folder would move every hidden link into the fallback, which is a one-call way to
  // unhide a whole branch; the fallback itself must not be a hidden folder either way.
  if (hidden.has(id) || hidden.has(input.fallbackCategoryId)) throw ApiError.notFound('Category not found')
  const children = (await nav.categories()).filter((child) => child.parentId === id).map((child) => child.id)
  if (children.some((child) => hidden.has(child))) throw ApiError.notFound('Category not found')
  await nav.deleteCategory(id, input.fallbackCategoryId)
  return c.json({ ok: true })
})

navDataRoutes.post('/categories/order', async (c) => {
  const nav = store(c)
  const input = await body(c, zod(NavOrderSchema))
  await nav.reorderCategories(input.parentId ?? null, input.orderedIds, await hiddenFor(c, nav))
  return c.json({ ok: true })
})

navDataRoutes.post('/categories/order-batch', async (c) => {
  const nav = store(c)
  const input = await body(c, zod(NavCategoryOrderBatchSchema))
  const hidden = await hiddenFor(c, nav)
  for (const group of input.groups) await nav.reorderCategories(group.parentId ?? null, group.orderedIds, hidden)
  return c.json({ ok: true })
})

navDataRoutes.post('/categories/:id/unlock', async (c) => {
  const nav = store(c)
  const id = c.req.param('id')
  const user = userId(c)
  const category = await nav.category(id)
  if (!category) throw ApiError.notFound('Category not found')
  const clientIp = requestClientIp(c)
  const sharedSecret = Boolean(category.use_default_password)
  const input = await body(c, zod(NavUnlockSchema))
  await reserveUnlockAttempt(c.env.DB, user, id, clientIp, sharedSecret)
  const ok = await verifyCategoryPassword(category, input.password, c.env.NAV_DEFAULT_CATEGORY_PASSWORD)
  if (!ok) throw new ApiError(401, 'wrong_password', 'Wrong category password')
  await clearUnlockFailures(c.env.DB, user, id)
  const unlock = await createCategoryUnlock(c.env.DB, user, id)
  return c.json(unlock)
})

async function hiddenFor(c: Context<AppBindings>, nav: NavStore): Promise<Set<string>> {
  return hiddenCategories(await nav.categories(), await unlocked(c))
}

async function assertLinkWritable(c: Context<AppBindings>, nav: NavStore, id: string, targetCategoryId?: string): Promise<void> {
  const row = await nav.linkRow(id)
  if (!row) throw ApiError.notFound('Link not found')
  const hidden = await hiddenFor(c, nav)
  if (hidden.has(row.category_id)) throw ApiError.notFound('Link not found')
  if (targetCategoryId && hidden.has(targetCategoryId)) throw ApiError.notFound('Category not found')
}

navDataRoutes.post('/links', async (c) => {
  const nav = store(c)
  const input = await body(c, zod(NavLinkCreateSchema))
  if ((await hiddenFor(c, nav)).has(input.categoryId)) throw ApiError.notFound('Category not found')
  const url = normalizeLinkUrl(input.url)
  if (!url) throw ApiError.badRequest('Unsupported url')
  const link = await nav.createLink({
    id: input.id,
    title: input.title,
    url,
    icon: input.icon?.trim() || null,
    description: input.description?.trim() || null,
    tags: input.tags,
    categoryId: input.categoryId,
    pinned: Boolean(input.pinned),
  })
  return c.json({ link })
})

navDataRoutes.patch('/links/:id', async (c) => {
  const nav = store(c)
  const input = await body(c, zod(NavLinkPatchSchema))
  await assertLinkWritable(c, nav, c.req.param('id'), input.categoryId)
  const patch: Parameters<NavStore['updateLink']>[1] = {}
  if (input.title !== undefined) patch.title = input.title
  if (input.url !== undefined) {
    const url = normalizeLinkUrl(input.url)
    if (!url) throw ApiError.badRequest('Unsupported url')
    patch.url = url
  }
  if (input.icon !== undefined) patch.icon = input.icon?.trim() || null
  if (input.description !== undefined) patch.description = input.description?.trim() || null
  if (input.tags !== undefined) patch.tags = input.tags
  if (input.categoryId !== undefined) patch.categoryId = input.categoryId
  if (input.pinned !== undefined) patch.pinned = input.pinned
  const link = await nav.updateLink(c.req.param('id'), patch)
  return c.json({ link })
})

navDataRoutes.delete('/links/:id', async (c) => {
  const nav = store(c)
  await assertLinkWritable(c, nav, c.req.param('id'))
  await nav.deleteLink(c.req.param('id'))
  return c.json({ ok: true })
})

navDataRoutes.post('/links/order', async (c) => {
  const nav = store(c)
  const input = await body(c, zod(NavOrderSchema))
  if (input.scope === 'category' && !input.categoryId) throw ApiError.badRequest('categoryId is required')
  const unlockIds = await unlocked(c)
  const hiddenCategoryIds = hiddenCategories(await nav.categories(), unlockIds)
  if (input.categoryId && hiddenCategoryIds.has(input.categoryId)) throw ApiError.notFound('Category not found')
  await nav.reorderLinks(input.scope === 'category' ? 'category' : 'pinned', input.orderedIds, input.categoryId, hiddenCategoryIds)
  return c.json({ ok: true })
})

navDataRoutes.post('/visits', async (c) => {
  const input = await body(c, zod(NavVisitsSchema))
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-visits:${userId(c)}`, maxAttempts: 600, windowMs: 60_000 },
  ]))
  const nav = store(c)
  await nav.recordVisits(input.batchId, input.visits, await hiddenFor(c, nav))
  return c.json({ ok: true })
})

navDataRoutes.post('/import', async (c) => {
  const nav = store(c)
  const input = await body(c, zod(NavImportSchema))
  // A payload can name folders that exist neither in the account nor in itself. Those entries are not
  // dropped and not filed under whichever id a Set happens to hold first: they go to the reserved folder
  // and the answer counts them, so the reader is told where the strays landed.
  const existing = new Set((await nav.categories()).map((category) => category.id))
  const imported = new Set(input.categories.map((category) => category.id))
  const known = new Set([...existing, ...imported])
  const remapped = input.links.filter((link) => !known.has(link.categoryId)).length
  const sentinel = remapped > 0 ? await sentinelCategory(nav, input.fallbackCategoryName) : null
  const links = input.links.map((link) => (known.has(link.categoryId) ? link : { ...link, categoryId: sentinel ?? link.categoryId }))
  // The account-wide cap the parsers honour is enforced here too: the server is the boundary, and a client
  // that chunks 200 at a time can otherwise walk the collection past any number the UI promises.
  const held = await nav.countLinks()
  const semanticDedup = input.semanticDedup === true
  const keyOf = (url: string): string => semanticDedup ? semanticUrlKey(url) ?? url : url
  const matches = await nav.existingLinkMatches(links.map((link) => link.id), links.map((link) => keyOf(link.url)), semanticDedup)
  const seenUrls = matches.keys
  const seenIds = matches.ids
  let growth = 0
  for (const link of links) {
    if (seenIds.has(link.id)) continue
    const urlKey = keyOf(link.url)
    if (input.skipExisting !== false && seenUrls.has(urlKey)) continue
    growth += 1
    seenIds.add(link.id)
    seenUrls.add(urlKey)
  }
  if (held + growth > NAV_LIMITS.importMaxLinks) {
    throw new ApiError(413, 'nav_import_limit', `This account holds ${held} bookmarks and the limit is ${NAV_LIMITS.importMaxLinks}; ${growth} more would not fit`)
  }
  // An import upserts by id, so a payload naming a locked category would rewrite its name and parent — or
  // file someone else's links into it — without ever asking for the key.
  const hidden = await hiddenFor(c, nav)
  if (input.categories.some((category) => hidden.has(category.id)) || links.some((link) => hidden.has(link.categoryId))) {
    throw ApiError.notFound('Category not found')
  }
  const result = await nav.importData(input.categories, links, input.skipExisting !== false, true, true, false, hidden, input.semanticDedup === true)
  // The store also reports how many categories landed, which the restore path needs; the import answer
  // carries the three counts its readers act on.
  return c.json({ imported: result.imported, skipped: result.skipped, remapped })
})

navDataRoutes.post('/links/batch', async (c) => {
  const nav = store(c)
  const input = await body(c, zod(NavBatchSchema))
  const hidden = await hiddenFor(c, nav)
  // The ids named in the request, read by key and looked up in a map: scanning the tenant's whole list
  // once per id turned a 500-id batch into seconds of isolate time on a large collection.
  const rows = new Map((await nav.linksByIds(input.ids)).map((row) => [row.id, row]))
  for (const id of input.ids) {
    const row = rows.get(id)
    if (row && hidden.has(row.category_id)) throw ApiError.notFound('Link not found')
  }
  if (input.action === 'delete') return c.json(await nav.deleteLinks(input.ids))
  if (input.action === 'move') {
    if (!input.fallbackCategoryId) throw ApiError.badRequest('fallbackCategoryId is required')
    if (hidden.has(input.fallbackCategoryId)) throw ApiError.notFound('Category not found')
    return c.json(await nav.moveLinks(input.ids, input.fallbackCategoryId))
  }
  if (input.action === 'tags') {
    if (!input.tags) throw ApiError.badRequest('tags are required')
    return c.json(await nav.tagLinks(input.ids, input.tags))
  }
  if (!input.template) throw ApiError.badRequest('template is required')
  return c.json(await nav.rewriteLinks(input.ids, input.template))
})

export const navSettingsRoutes = new Hono<AppBindings>()
navSettingsRoutes.use('*', requireAuth)
navSettingsRoutes.use('*', withNavWriteLease)

navSettingsRoutes.get('/', async (c) => {
  const nav = store(c)
  const [settings, webdav] = await Promise.all([nav.settings(), nav.webdavSettings()])
  return c.json({ ...settings, webdav })
})

navSettingsRoutes.put('/:group', async (c) => {
  const group = c.req.param('group')
  const nav = store(c)
  if (group === 'webdav') {
    const raw = await c.req.json().catch(() => null)
    const value = zod(NavWebdavSettingsPutSchema)(raw)
    await nav.saveWebdavConfig(value.url, value.username)
    return c.json(await nav.webdavSettings())
  }
  if (group !== 'display' && group !== 'search' && group !== 'ai') throw ApiError.notFound('Unknown settings group')
  const raw = await c.req.json().catch(() => null)
  if (group === 'display') {
    const value = zod(NavDisplaySettingsSchema)(raw)
    await nav.saveSettingsGroup('display', value)
    return c.json({ value })
  }
  if (group === 'search') {
    const value = zod(NavSearchSettingsSchema)(raw)
    await nav.saveSettingsGroup('search', value)
    return c.json({ value })
  }
  const value = zod(NavAiSettingsSchema)(raw)
  await nav.saveSettingsGroup('ai', value)
  return c.json({ value })
})
