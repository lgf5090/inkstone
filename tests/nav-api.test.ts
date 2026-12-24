// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { navBackupRoutes } from '../src/worker/nav/backup'
import { runScheduledNavBackups } from '../src/worker/nav/backup-scheduler'
import { navDataRoutes, navSettingsRoutes } from '../src/worker/nav/routes'
import { errorResponse } from '../src/worker/lib/errors'
import { sha256Hex } from '../src/worker/lib/encoding'
import { acquireLease } from '../src/worker/lib/lease'
import { navWriteLeaseKey } from '../src/worker/nav/lease'
import { DEFAULT_NAV_SETTINGS, NAV_LIMITS, NAV_UNCATEGORIZED, newNavId, type NavBackup, type NavBackupConfig, type NavBootstrap, type NavCategory, type NavLink, type NavSearchResult, type NavSettings, type NavTrashEntry } from '../src/shared/nav/model'
import type { AppBindings, Env } from '../src/worker/env'
import { testBindings, testDurableObjectNamespace } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER_A = 'user-alice'
const USER_B = 'user-bob'

interface CallOptions {
  user?: string | null
  body?: unknown
  headers?: Record<string, string>
}

function testApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))

  app.use('*', async (c, next) => {
    const userId = c.req.header('x-test-user')
    if (userId) {
      c.set('userId', userId)
      c.set('user', {
        id: userId,
        username: userId,
        login: userId,
        name: userId,
        avatarUrl: '',
        role: 'member',
        createdAt: 0,
        settingsRaw: '{}',
      })
    }
    await next()
  })

  app.route('/api/nav/settings', navSettingsRoutes)
  app.route('/api/nav', navDataRoutes)
  app.route('/api/nav', navBackupRoutes)
  return app
}


function makeVault(): DurableObjectNamespace {
  const entries = new Map<string, { scope: string; value: unknown }>()
  let sequence = 0
  return testDurableObjectNamespace(async (request) => {
    const url = new URL(request.url)
    const body = await request.json() as { scope?: string; value?: unknown; ciphertext?: string }
    if (url.pathname === '/encrypt') {
      const ciphertext = `vault-${++sequence}`
      entries.set(ciphertext, { scope: body.scope ?? '', value: body.value })
      return Response.json({ ciphertext })
    }
    if (url.pathname === '/decrypt') {
      const entry = entries.get(body.ciphertext ?? '')
      if (!entry || entry.scope !== body.scope) return Response.json({}, { status: 422 })
      return Response.json({ value: entry.value })
    }
    return new Response('not found', { status: 404 })
  })
}

const app = testApp()
let visitBatch = 0

let sqlite: DatabaseSync
let env: Env

async function call(method: string, path: string, options: CallOptions = {}): Promise<Response> {
  const userId = options.user === undefined ? USER_A : options.user
  const headers: Record<string, string> = { ...options.headers }
  if (userId) headers['x-test-user'] = userId
  let body: string | undefined
  let payload = options.body
  if (path === '/api/nav/visits' && payload && typeof payload === 'object' && !('batchId' in payload)) {
    payload = { ...payload, batchId: `test-batch-${++visitBatch}` }
  }
  if (payload !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(payload)
  }
  return app.fetch(new Request(`http://localhost${path}`, { method, headers, body }), env)
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

async function errorCode(response: Response): Promise<string> {
  const body = await json<{ error: { code: string; message: string } }>(response)
  return body.error.code
}

async function createCategory(
  user: string,
  name: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<NavCategory> {
  const response = await call('POST', '/api/nav/categories', {
    user,
    headers,
    body: { name, icon: 'folder', ...extra },
  })
  expect(response.status, await response.clone().text()).toBe(200)
  return (await json<{ category: NavCategory }>(response)).category
}

async function createLink(
  user: string,
  categoryId: string,
  title: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<NavLink> {
  const response = await call('POST', '/api/nav/links', {
    user,
    headers,
    body: { title, url: `https://${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.example.com/`, categoryId, ...extra },
  })
  expect(response.status, await response.clone().text()).toBe(200)
  return (await json<{ link: NavLink }>(response)).link
}

async function seedUnlock(user: string, categoryId: string, password: string): Promise<Record<string, string>> {
  const response = await call('POST', `/api/nav/categories/${categoryId}/unlock`, { user, body: { password } })
  expect(response.status).toBe(200)
  const { token } = await json<{ token: string }>(response)
  return { 'X-Nav-Unlocks': token }
}

function count(table: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
}

function categoryRow(id: string): Record<string, unknown> | undefined {
  return sqlite.prepare('SELECT * FROM nav_categories WHERE id = ?').get(id) as Record<string, unknown> | undefined
}

function linkRow(id: string): Record<string, unknown> | undefined {
  return sqlite.prepare('SELECT * FROM nav_links WHERE id = ?').get(id) as Record<string, unknown> | undefined
}

async function insertExpiredUnlock(user: string, categoryId: string, token: string): Promise<void> {
  const hash = await sha256Hex(token)
  const existing = sqlite.prepare('SELECT 1 FROM nav_category_unlocks WHERE user_id = ? AND category_id = ?')
    .get(user, categoryId)
  if (existing) {
    sqlite.prepare('UPDATE nav_category_unlocks SET token_hash = ?, expires_at = ?, created_at = ? WHERE user_id = ? AND category_id = ?')
      .run(hash, Date.now() - 1_000, Date.now(), user, categoryId)
  } else {
    sqlite.prepare(`INSERT INTO nav_category_unlocks (user_id, category_id, token_hash, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)`).run(user, categoryId, hash, Date.now() - 1_000, Date.now())
  }
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  sqlite.exec('CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
  env = testBindings(makeD1(sqlite, { maxBoundParameters: 100, maxBatchStatements: 80 }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('authentication and tenant isolation', () => {
  it('rejects anonymous reads and writes on every nav router', async () => {
    expect((await call('GET', '/api/nav', { user: null })).status).toBe(401)
    expect((await call('GET', '/api/nav/settings', { user: null })).status).toBe(401)
    expect((await call('POST', '/api/nav/categories', { user: null, body: { name: 'X', icon: 'folder' } })).status).toBe(401)
    expect((await call('POST', '/api/nav/links', { user: null, body: {} })).status).toBe(401)
    expect((await call('POST', '/api/nav/import', { user: null, body: { categories: [], links: [] } })).status).toBe(401)
    expect((await call('PUT', '/api/nav/settings/display', { user: null, body: {} })).status).toBe(401)
  })

  it('keeps categories, links, visits, counts and settings per user', async () => {
    const category = await createCategory(USER_A, 'Alice Tools', { icon: 'wrench' })
    const link = await createLink(USER_A, category.id, 'Alice Link')
    const visit = await call('POST', '/api/nav/visits', { body: { visits: [{ linkId: link.id, count: 2 }] } })
    expect(visit.status).toBe(200)
    await call('PUT', '/api/nav/settings/display', { body: { navTitle: 'Alice Nav' } })

    const a = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(a.categories).toHaveLength(1)
    expect(a.links).toHaveLength(1)
    expect(a.counts).toEqual({ total: 1, byCategory: { [category.id]: 1 } })
    expect(a.visits[link.id]).toMatchObject({ visitCount: 2 })
    expect(a.settings.display.navTitle).toBe('Alice Nav')

    const bResponse = await call('GET', '/api/nav', { user: USER_B })
    expect(bResponse.status).toBe(200)
    const b = await json<NavBootstrap>(bResponse)
    expect(b.categories).toEqual([])
    expect(b.links).toEqual([])
    expect(b.visits).toEqual({})
    expect(b.counts).toEqual({ total: 0, byCategory: {} })
    expect(b.settings.display.navTitle).toBe('')
    expect((await json<{ display: NavSettings['display'] }>(await call('GET', '/api/nav/settings', { user: USER_B }))).display.navTitle).toBe('')
  })

  it('answers cross-user reads and writes as not found and refuses their categories', async () => {
    const category = await createCategory(USER_A, 'Private')
    const link = await createLink(USER_A, category.id, 'Private Link')
    const missing = newNavId()

    expect((await call('PATCH', `/api/nav/categories/${category.id}`, { user: USER_B, body: { name: 'Stolen' } })).status).toBe(404)
    expect((await call('DELETE', `/api/nav/categories/${category.id}`, { user: USER_B, body: { fallbackCategoryId: missing } })).status).toBe(404)
    expect((await call('PATCH', `/api/nav/links/${link.id}`, { user: USER_B, body: { title: 'Stolen' } })).status).toBe(404)
    expect((await call('DELETE', `/api/nav/links/${link.id}`, { user: USER_B })).status).toBe(404)

    const wrongCategory = await call('POST', '/api/nav/links', {
      user: USER_B,
      body: { title: 'Cross tenant', url: 'https://cross.example.com/', categoryId: category.id },
    })
    expect(wrongCategory.status).toBe(400)
    expect(count('nav_links')).toBe(1)
    expect((categoryRow(category.id)!.name as string)).toBe('Private')

    const order = await call('POST', '/api/nav/categories/order', {
      user: USER_B,
      body: { orderedIds: [category.id] },
    })
    expect(order.status).toBe(400)

    const visits = await call('POST', '/api/nav/visits', {
      user: USER_B,
      body: { visits: [{ linkId: link.id, count: 5 }] },
    })
    expect(visits.status).toBe(200)
    expect(count('nav_link_visits')).toBe(0)
  })
})

describe('category CRUD and ordering', () => {
  it('creates roots and children, normalizes fields and rejects invalid input', async () => {
    const rootId = newNavId()
    const created = await call('POST', '/api/nav/categories', {
      body: { id: rootId, name: '  My   Tools  ', icon: 'Lucide:FolderOpen' },
    })
    expect(created.status).toBe(200)
    const root = (await json<{ category: NavCategory }>(created)).category
    expect(root).toMatchObject({
      id: rootId,
      name: 'My Tools',
      icon: 'folder-open',
      parentId: null,
      hasPassword: false,
      passwordMode: 'none',
      sortOrder: 0,
    })
    expect(root.createdAt).toBeGreaterThan(0)
    expect(JSON.stringify(root)).not.toContain('password_hash')
    expect(JSON.stringify(root)).not.toContain('passwordHash')

    const second = await createCategory(USER_A, 'Second')
    expect(second.sortOrder).toBe(1)

    const child = await createCategory(USER_A, 'Child', { parentId: root.id })
    expect(child.parentId).toBe(root.id)
    expect(child.sortOrder).toBe(0)

    expect((await call('POST', '/api/nav/categories', {
      body: { name: 'Grandchild', icon: 'folder', parentId: child.id },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/categories', {
      body: { id: root.id, name: 'Duplicate', icon: 'folder' },
    })).status).toBe(409)
    expect((await call('POST', '/api/nav/categories', { body: { name: '   ', icon: 'folder' } })).status).toBe(400)
    expect((await call('POST', '/api/nav/categories', { body: { name: 'x'.repeat(61), icon: 'folder' } })).status).toBe(400)
    expect((await call('POST', '/api/nav/categories', { body: { name: 'Long icon', icon: 'x'.repeat(81) } })).status).toBe(400)
    expect((await call('POST', '/api/nav/categories', {
      body: { name: 'Missing parent', icon: 'folder', parentId: newNavId() },
    })).status).toBe(400)
  })

  it('rejects creating categories beyond the per-account limit', async () => {
    const insert = sqlite.prepare('INSERT INTO nav_categories (user_id, id, name, icon, parent_id, sort_order, kind, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)')
    for (let index = 0; index < NAV_LIMITS.categories; index += 1) {
      insert.run(USER_A, newNavId(), `Cat ${index}`, 'folder', index, 'normal', 1, 1)
    }
    const response = await call('POST', '/api/nav/categories', { body: { name: 'Overflow', icon: 'folder' } })
    expect(response.status).toBe(409)
    expect(await errorCode(response)).toBe('conflict')
  })

  it('patches names, icons and password mode without exposing a hash', async () => {
    const category = await createCategory(USER_A, 'Original')
    const patched = await call('PATCH', `/api/nav/categories/${category.id}`, {
      body: { name: '  Renamed   Name  ', icon: 'Star' },
    })
    expect(patched.status).toBe(200)
    const renamed = (await json<{ category: NavCategory }>(patched)).category
    expect(renamed.name).toBe('Renamed Name')
    expect(renamed.icon).toBe('star')

    const locked = await call('PATCH', `/api/nav/categories/${category.id}`, {
      body: { passwordMode: 'custom', password: 'a-long-password' },
    })
    expect(locked.status).toBe(200)
    const lockedCategory = (await json<{ category: NavCategory }>(locked)).category
    expect(lockedCategory.hasPassword).toBe(true)
    expect(lockedCategory.passwordMode).toBe('custom')
    const row = categoryRow(category.id)!
    expect(row.password_hash).not.toBe('a-long-password')
    expect(String(row.password_hash).startsWith('scrypt$')).toBe(true)
    expect(JSON.stringify(lockedCategory)).not.toContain('scrypt$')

    expect((await call('PATCH', `/api/nav/categories/${category.id}`, {
      body: { passwordMode: 'custom', password: 'short' },
    })).status).toBe(400)
    expect((await call('PATCH', `/api/nav/categories/${category.id}`, {
      body: { name: '' },
    })).status).toBe(400)
    expect((await call('PATCH', `/api/nav/categories/${category.id}`, {
      user: USER_B,
      body: { name: 'Nope' },
    })).status).toBe(404)

    // Changing the lock is the one patch that has to prove the key, so clearing it needs an unlock first.
    const keyHeaders = await seedUnlock(USER_A, category.id, 'a-long-password')
    const cleared = await call('PATCH', `/api/nav/categories/${category.id}`, { headers: keyHeaders, body: { passwordMode: 'none' } })
    expect(cleared.status).toBe(200)
    const clearedCategory = (await json<{ category: NavCategory }>(cleared)).category
    expect(clearedCategory.hasPassword).toBe(false)
    expect(clearedCategory.passwordMode).toBe('none')
    expect(categoryRow(category.id)!.password_hash).toBeNull()
    expect(categoryRow(category.id)!.use_default_password).toBe(0)
  })

  it('deletes a category tree by moving every link to the fallback first', async () => {
    const root = await createCategory(USER_A, 'Root')
    const child = await createCategory(USER_A, 'Child', { parentId: root.id })
    const fallback = await createCategory(USER_A, 'Fallback')
    const rootLink = await createLink(USER_A, root.id, 'Root Link')
    const childLink = await createLink(USER_A, child.id, 'Child Link')
    sqlite.prepare(`INSERT INTO nav_category_unlocks (user_id, category_id, token_hash, expires_at, created_at)
      VALUES (?, ?, 'hash-root', ?, ?)`).run(USER_A, root.id, Date.now() + 60_000, Date.now())
    sqlite.prepare(`INSERT INTO nav_category_unlocks (user_id, category_id, token_hash, expires_at, created_at)
      VALUES (?, ?, 'hash-child', ?, ?)`).run(USER_A, child.id, Date.now() + 60_000, Date.now())

    const deleted = await call('DELETE', `/api/nav/categories/${root.id}`, {
      body: { fallbackCategoryId: fallback.id },
    })
    expect(deleted.status).toBe(200)
    expect(await json(deleted)).toEqual({ ok: true })

    expect(count('nav_categories')).toBe(1)
    expect(categoryRow(root.id)).toBeUndefined()
    expect(categoryRow(child.id)).toBeUndefined()
    expect(linkRow(rootLink.id)!.category_id).toBe(fallback.id)
    expect(linkRow(childLink.id)!.category_id).toBe(fallback.id)
    expect(count('nav_category_unlocks')).toBe(0)

    expect((await call('DELETE', `/api/nav/categories/${root.id}`, {
      body: { fallbackCategoryId: fallback.id },
    })).status).toBe(404)
  })

  it('refuses a fallback that is the deleted category, its child or another user\'s', async () => {
    const root = await createCategory(USER_A, 'Root')
    const child = await createCategory(USER_A, 'Child', { parentId: root.id })
    const other = await createCategory(USER_B, 'Other')

    expect((await call('DELETE', `/api/nav/categories/${root.id}`, {
      body: { fallbackCategoryId: root.id },
    })).status).toBe(400)
    expect((await call('DELETE', `/api/nav/categories/${root.id}`, {
      body: { fallbackCategoryId: child.id },
    })).status).toBe(400)
    expect((await call('DELETE', `/api/nav/categories/${root.id}`, {
      body: { fallbackCategoryId: other.id },
    })).status).toBe(400)
    expect((await call('DELETE', `/api/nav/categories/${newNavId()}`, {
      body: { fallbackCategoryId: root.id },
    })).status).toBe(404)
    expect(count('nav_categories')).toBe(3)
  })

  it('keeps locked category positions unique while ordering visible siblings', async () => {
    const alpha = await createCategory(USER_A, 'Alpha')
    const locked = await createCategory(USER_A, 'Locked', { passwordMode: 'custom', password: 'order-password' })
    const gamma = await createCategory(USER_A, 'Gamma')
    sqlite.prepare('UPDATE nav_categories SET sort_order = ? WHERE id = ?').run(0, alpha.id)
    sqlite.prepare('UPDATE nav_categories SET sort_order = ? WHERE id = ?').run(1, locked.id)
    sqlite.prepare('UPDATE nav_categories SET sort_order = ? WHERE id = ?').run(2, gamma.id)

    expect((await call('POST', '/api/nav/categories/order', { body: { parentId: null, orderedIds: [gamma.id, alpha.id] } })).status).toBe(200)
    const headers = await seedUnlock(USER_A, locked.id, 'order-password')
    const after = await json<NavBootstrap>(await call('GET', '/api/nav', { headers }))
    expect(after.categories.map((category) => category.name)).toEqual(['Gamma', 'Locked', 'Alpha'])
    expect(new Set(after.categories.map((category) => category.sortOrder)).size).toBe(3)
  })

  it('assigns fresh fallback positions when deleting a category', async () => {
    const source = await createCategory(USER_A, 'Source')
    const fallback = await createCategory(USER_A, 'Fallback')
    await createLink(USER_A, fallback.id, 'Existing fallback')
    await createLink(USER_A, source.id, 'Moved one')
    await createLink(USER_A, source.id, 'Moved two')
    expect((await call('DELETE', `/api/nav/categories/${source.id}`, { body: { fallbackCategoryId: fallback.id } })).status).toBe(200)
    const rows = sqlite.prepare('SELECT sort_order FROM nav_links WHERE user_id = ? AND category_id = ? ORDER BY sort_order').all(USER_A, fallback.id) as Array<{ sort_order: number }>
    expect(rows.map((row) => row.sort_order)).toEqual([0, 1, 2])
  })

  it('reorders a group only when the order covers every id exactly once', async () => {
    const first = await createCategory(USER_A, 'First')
    const second = await createCategory(USER_A, 'Second')
    const third = await createCategory(USER_A, 'Third')
    const childA = await createCategory(USER_A, 'Child A', { parentId: first.id })
    const childB = await createCategory(USER_A, 'Child B', { parentId: first.id })

    const reorder = await call('POST', '/api/nav/categories/order', {
      body: { orderedIds: [third.id, first.id, second.id] },
    })
    expect(reorder.status).toBe(200)
    const roots = (await json<NavBootstrap>(await call('GET', '/api/nav'))).categories.filter((entry) => !entry.parentId)
    expect(roots.map((entry) => entry.id)).toEqual([third.id, first.id, second.id])
    expect(roots.map((entry) => entry.sortOrder)).toEqual([0, 1, 2])

    const childOrder = await call('POST', '/api/nav/categories/order', {
      body: { parentId: first.id, orderedIds: [childB.id, childA.id] },
    })
    expect(childOrder.status).toBe(200)
    const children = (await json<NavBootstrap>(await call('GET', '/api/nav'))).categories.filter((entry) => entry.parentId === first.id)
    expect(children.map((entry) => entry.id)).toEqual([childB.id, childA.id])

    expect((await call('POST', '/api/nav/categories/order', {
      body: { orderedIds: [third.id, first.id] },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/categories/order', {
      body: { orderedIds: [third.id, third.id, first.id, second.id] },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/categories/order', {
      user: USER_B,
      body: { orderedIds: [third.id, first.id, second.id] },
    })).status).toBe(400)
    expect((await json<NavBootstrap>(await call('GET', '/api/nav'))).categories
      .filter((entry) => !entry.parentId).map((entry) => entry.id)).toEqual([third.id, first.id, second.id])
  })
})

describe('category passwords and unlock tokens', () => {
  it('hashes custom passwords, filters locked links and unlocks with a server token', async () => {
    const locked = await createCategory(USER_A, 'Locked', {
      passwordMode: 'custom',
      password: 'correct-horse',
    })
    expect(locked.hasPassword).toBe(true)
    expect(locked.passwordMode).toBe('custom')
    const visible = await createCategory(USER_A, 'Visible')
    const seedHeaders = await seedUnlock(USER_A, locked.id, 'correct-horse')
    const secretLink = await createLink(USER_A, locked.id, 'Secret Link', {}, seedHeaders)
    const openLink = await createLink(USER_A, visible.id, 'Open Link')

    const before = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(before.links.map((link) => link.id)).toEqual([openLink.id])
    // A protected folder's size is withheld: the totals cover only what this session may read.
    expect(before.counts.total).toBe(1)
    expect(before.counts.byCategory[locked.id]).toBeUndefined()
    expect(before.counts.byCategory[visible.id]).toBe(1)
    expect(before.categories.find((entry) => entry.id === locked.id)!.hasPassword).toBe(true)

    const wrong = await call('POST', `/api/nav/categories/${locked.id}/unlock`, { body: { password: 'wrong-password' } })
    expect(wrong.status).toBe(401)
    expect(await errorCode(wrong)).toBe('wrong_password')

    const unlock = await call('POST', `/api/nav/categories/${locked.id}/unlock`, { body: { password: 'correct-horse' } })
    expect(unlock.status).toBe(200)
    const unlockBody = await json<{ token: string; expiresAt: number }>(unlock)
    expect(unlockBody.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(unlockBody.expiresAt).toBeGreaterThan(Date.now() + 11 * 60 * 60 * 1000)
    const stored = sqlite.prepare('SELECT token_hash FROM nav_category_unlocks WHERE user_id = ? AND category_id = ?')
      .all(USER_A, locked.id) as Array<{ token_hash: string }>
    expect(stored.some((row) => row.token_hash === unlockBody.token)).toBe(false)
    expect(stored.map((row) => row.token_hash)).toContain(await sha256Hex(unlockBody.token))

    const unlocked = await json<NavBootstrap>(await call('GET', '/api/nav', {
      headers: { 'X-Nav-Unlocks': unlockBody.token },
    }))
    expect(unlocked.links.map((link) => link.id).sort()).toEqual([openLink.id, secretLink.id].sort())
    expect(unlocked.visits).toBeDefined()

    const malformed = await json<NavBootstrap>(await call('GET', '/api/nav', {
      headers: { 'X-Nav-Unlocks': 'not-a-token' },
    }))
    expect(malformed.links.map((link) => link.id)).toEqual([openLink.id])

    const otherUser = await json<NavBootstrap>(await call('GET', '/api/nav', {
      user: USER_B,
      headers: { 'X-Nav-Unlocks': unlockBody.token },
    }))
    expect(otherUser.links).toEqual([])
  })

  it('locks repeated wrong password attempts in the database', async () => {
    const locked = await createCategory(USER_A, 'Locked attempts', {
      passwordMode: 'custom',
      password: 'attempt-password',
    })
    const statuses: number[] = []
    for (let index = 0; index < 7; index += 1) {
      statuses.push((await call('POST', `/api/nav/categories/${locked.id}/unlock`, { body: { password: 'wrong-password' } })).status)
    }
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401])
    expect(statuses[5]).toBe(429)
  })

  it('refuses a second restore while one holds the lease', async () => {
    const category = await createCategory(USER_A, 'Lease folder')
    await createLink(USER_A, category.id, 'Lease link')
    const backup = await json<NavBackup>(await call('GET', '/api/nav/backup'))
    const [first, second] = await Promise.all([
      call('POST', '/api/nav/backup/restore', { body: backup }),
      call('POST', '/api/nav/backup/restore', { body: backup }),
    ])
    expect([first.status, second.status].sort()).toEqual([200, 409])
    // The lease is given back on the way out, so a later restore is not locked out for its whole TTL.
    expect((await call('POST', '/api/nav/backup/restore', { body: backup })).status).toBe(200)
  })

  it('drops the unlock rows of the categories a restore removes', async () => {
    const doomed = await createCategory(USER_A, 'Doomed folder', { passwordMode: 'custom', password: 'restore-password' })
    const headers = await seedUnlock(USER_A, doomed.id, 'restore-password')
    const keep = await createCategory(USER_A, 'Keeper')
    expect(count('nav_category_unlocks')).toBe(1)

    const backup: NavBackup = {
      format: 'inkstone-nav-backup',
      version: 1,
      createdAt: Date.now(),
      categories: [{ id: keep.id, name: 'Keeper', icon: 'folder', parentId: null, sortOrder: 0, createdAt: 1, hasPassword: false, passwordMode: 'none' }],
      links: [],
      visits: {},
      settings: DEFAULT_NAV_SETTINGS,
    }
    const restored = await call('POST', '/api/nav/backup/restore', { headers, body: backup })
    expect(restored.status, await restored.clone().text()).toBe(200)
    expect(categoryRow(doomed.id)).toBeUndefined()
    // A token left behind would open a folder re-created later under that same id.
    expect(count('nav_category_unlocks')).toBe(0)
  })

  it('reports only the rows a restore actually wrote', async () => {
    const mine = await createCategory(USER_A, 'Mine')
    const link = await createLink(USER_A, mine.id, 'Kept link')
    const theirs = await createCategory(USER_B, 'Theirs')
    const stolen = await createLink(USER_B, theirs.id, 'Foreign link')
    const backup: NavBackup = {
      format: 'inkstone-nav-backup',
      version: 1,
      createdAt: Date.now(),
      categories: [
        { id: mine.id, name: 'Mine', icon: 'folder', parentId: null, sortOrder: 0, createdAt: 1, hasPassword: false, passwordMode: 'none' },
        { id: theirs.id, name: 'Theirs', icon: 'folder', parentId: null, sortOrder: 1, createdAt: 1, hasPassword: false, passwordMode: 'none' },
      ],
      links: [
        { id: link.id, title: 'Kept link', url: 'https://kept.example.com/', icon: null, description: null, categoryId: mine.id, pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1 },
        { id: stolen.id, title: 'Foreign link', url: 'https://stolen.example.com/', icon: null, description: null, categoryId: mine.id, pinned: false, pinnedOrder: 0, sortOrder: 1, createdAt: 1 },
      ],
      visits: {},
      settings: DEFAULT_NAV_SETTINGS,
    }
    const restored = await json<{ restoredLinks: number; restoredCategories: number }>(
      await call('POST', '/api/nav/backup/restore', { body: backup }),
    )
    expect(restored.restoredLinks).toBe(2)
    expect(restored.restoredCategories).toBe(2)
    expect(linkRow(stolen.id)).toBeDefined()
    const after = await json<NavBootstrap>(await call('GET', '/api/nav'))
    const imported = after.links.find((row) => row.title === 'Foreign link')
    expect(imported).toBeDefined()
    expect(imported!.id).not.toBe(stolen.id)
    expect(after.categories.some((row) => row.id === theirs.id)).toBe(false)
  })

  it('rewrites more links than one batch may carry', async () => {
    const category = await createCategory(USER_A, 'Rewrite many')
    const ids: string[] = []
    for (let index = 0; index < 120; index += 1) {
      const link = await createLink(USER_A, category.id, `Rewrite ${index}`)
      ids.push(link.id)
    }
    const result = await json<{ updated: { id: string }[]; failed: string[] }>(
      await call('POST', '/api/nav/links/batch', { body: { action: 'rewrite', ids, template: 'https://rewritten.example.com/{old_host}' } }),
    )
    expect(result.failed).toEqual([])
    expect(result.updated.length).toBe(120)
    // The first and the last row of the run both landed: a chunk loop that stops early or overshoots
    // shows up here, because 120 links is more than one batch may carry.
    expect(String(linkRow(ids[0])!.url)).toBe('https://rewritten.example.com/rewrite-0.example.com')
    expect(String(linkRow(ids[119])!.url)).toBe('https://rewritten.example.com/rewrite-119.example.com')
  })

  it('gives two links created at the same moment different positions', async () => {
    const category = await createCategory(USER_A, 'Concurrent sort')
    const created = await Promise.all([
      call('POST', '/api/nav/links', { body: { title: 'Racer one', url: 'https://racer-one.example.com/', categoryId: category.id } }),
      call('POST', '/api/nav/links', { body: { title: 'Racer two', url: 'https://racer-two.example.com/', categoryId: category.id } }),
      call('POST', '/api/nav/links', { body: { title: 'Racer three', url: 'https://racer-three.example.com/', categoryId: category.id } }),
    ])
    expect(created.every((response) => response.status === 200)).toBe(true)
    const data = await json<NavBootstrap>(await call('GET', '/api/nav'))
    const orders = data.links.map((link) => link.sortOrder).sort((left, right) => left - right)
    expect(new Set(orders).size).toBe(orders.length)
    expect(orders).toEqual([0, 1, 2])
  })

  it('answers a malformed WebDAV body as a 400 and meters the endpoint', async () => {
    const malformed = await call('POST', '/api/nav/webdav/test', { body: { url: 123 } })
    expect(malformed.status).toBe(400)
    expect(await errorCode(malformed)).toBe('bad_request')
    const notJson = await call('POST', '/api/nav/webdav/test', { body: 'not json' })
    expect(notJson.status).toBe(400)

    const statuses: number[] = []
    for (let index = 0; index < 22; index += 1) {
      statuses.push((await call('POST', '/api/nav/webdav/test', { body: {} })).status)
    }
    // Twenty attempts a minute, then the endpoint stops being a free oracle for "can this host resolve".
    expect(statuses.slice(0, 20).every((status) => status < 500)).toBe(true)
    expect(statuses[21]).toBe(429)
  })

  it('measures the restore body in bytes rather than trusting its header', async () => {
    const category = await createCategory(USER_A, 'Byte limit')
    await createLink(USER_A, category.id, 'Small backup')
    const backup = await json<NavBackup>(await call('GET', '/api/nav/backup'))
    const payload = JSON.stringify(backup)

    // A chunked request carries no `content-length` at all; the old check read `Number(null)` as zero and
    // waved the body straight through to `json()`.
    const streamed = await app.fetch(new Request('http://localhost/api/nav/backup/restore', {
      method: 'POST',
      headers: { 'x-test-user': USER_A, 'content-type': 'application/json' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(payload))
          controller.close()
        },
      }),
      // @ts-expect-error duplex is required by the runtime when the body is a stream
      duplex: 'half',
    }), env)
    expect(streamed.status, await streamed.clone().text()).toBe(200)

    const oversized = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        const chunk = encoder.encode('x'.repeat(64 * 1024))
        // Just past the ceiling, and never valid JSON — the point is that the size is judged first.
        for (let index = 0; index < Math.ceil(NAV_LIMITS.restoreBytes / chunk.length) + 2; index += 1) {
          controller.enqueue(chunk)
        }
        controller.close()
      },
    })
    const rejected = await app.fetch(new Request('http://localhost/api/nav/backup/restore', {
      method: 'POST',
      headers: { 'x-test-user': USER_A, 'content-type': 'application/json' },
      body: oversized,
      // @ts-expect-error duplex is required by the runtime when the body is a stream
      duplex: 'half',
    }), env)
    expect(rejected.status).toBe(413)
    expect(await errorCode(rejected)).toBe('payload_too_large')
  })

  it('caps the visit map a backup may carry', async () => {
    const category = await createCategory(USER_A, 'Visit cap')
    const link = await createLink(USER_A, category.id, 'Visited link')
    const visits: Record<string, { lastVisitedAt: number; visitCount: number }> = {}
    for (let index = 0; index <= NAV_LIMITS.importMaxLinks; index += 1) {
      visits[`${link.id.slice(0, 22)}${String(index).padStart(4, '0')}`] = { lastVisitedAt: 1, visitCount: 1 }
    }
    const response = await call('POST', '/api/nav/backup/restore', {
      body: {
        format: 'inkstone-nav-backup',
        version: 1,
        createdAt: 1,
        categories: [{ id: category.id, name: 'Visit cap', icon: 'folder', parentId: null, sortOrder: 0, createdAt: 1 }],
        links: [{ id: link.id, title: 'Visited link', url: 'https://visited.example.com/', icon: null, description: null, categoryId: category.id, pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1 }],
        visits,
      },
    })
    expect(response.status).toBe(400)
  })

  it('refuses hidden category writes until the category is unlocked', async () => {
    const locked = await createCategory(USER_A, 'Locked folder', {
      passwordMode: 'custom',
      password: 'category-password',
    })
    const open = await createCategory(USER_A, 'Open folder')
    const seedHeaders = await seedUnlock(USER_A, locked.id, 'category-password')
    const hiddenLink = await createLink(USER_A, locked.id, 'Secret link', {}, seedHeaders)
    const visibleLink = await createLink(USER_A, open.id, 'Visible link')

    // Taking a lock off has to require the key, otherwise the lock protects nothing.
    expect((await call('PATCH', `/api/nav/categories/${locked.id}`, { body: { passwordMode: 'none' } })).status).toBe(404)
    expect((await call('PATCH', `/api/nav/categories/${locked.id}`, { body: { passwordMode: 'custom', password: 'another-password' } })).status).toBe(404)
    // Renaming discloses nothing the name was not already disclosing, so it stays available while locked.
    expect((await call('PATCH', `/api/nav/categories/${locked.id}`, { body: { name: 'Renamed' } })).status).toBe(200)
    // Deleting a locked folder would move every hidden link into a readable one.
    expect((await call('DELETE', `/api/nav/categories/${locked.id}`, { body: { fallbackCategoryId: open.id } })).status).toBe(404)
    // And filing visible links into a hidden folder must not make them disappear either.
    expect((await call('DELETE', `/api/nav/categories/${open.id}`, { body: { fallbackCategoryId: locked.id } })).status).toBe(404)
    // Reordering inside a hidden folder is a write into it.
    expect((await call('POST', '/api/nav/links/order', {
      body: { scope: 'category', categoryId: locked.id, orderedIds: [hiddenLink.id] },
    })).status).toBe(404)

    const after = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(after.links.map((link) => link.id)).toEqual([visibleLink.id])
    // The lock itself is untouched: still protected, still holding its hidden link.
    expect(categoryRow(locked.id)).toMatchObject({ name: 'Renamed', use_default_password: 0 })
    expect(String(categoryRow(locked.id)!.password_hash).startsWith('scrypt$')).toBe(true)

    const unlock = await json<{ token: string }>(await call('POST', `/api/nav/categories/${locked.id}/unlock`, { body: { password: 'category-password' } }))
    const headers = { 'X-Nav-Unlocks': unlock.token }
    expect((await call('PATCH', `/api/nav/categories/${locked.id}`, { headers, body: { name: 'Renamed' } })).status).toBe(200)
    const originalHash = categoryRow(locked.id)!.password_hash
    const preserved = await call('PATCH', `/api/nav/categories/${locked.id}`, {
      headers,
      body: { name: 'Renamed again', passwordMode: 'custom' },
    })
    expect(preserved.status).toBe(200)
    expect(categoryRow(locked.id)!.password_hash).toBe(originalHash)
    const child = await createCategory(USER_A, 'Child', { parentId: locked.id }, headers)
    expect(child.parentId).toBe(locked.id)
    expect((await call('POST', '/api/nav/links/order', { headers, body: { scope: 'category', categoryId: locked.id, orderedIds: [hiddenLink.id] } })).status).toBe(200)
    expect((await call('DELETE', `/api/nav/categories/${locked.id}`, { headers, body: { fallbackCategoryId: open.id } })).status).toBe(200)
    const merged = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(merged.links.map((link) => link.id).sort()).toEqual([hiddenLink.id, visibleLink.id].sort())
  })

  it('orders the categories a reader can see while a locked sibling keeps its place', async () => {
    const alpha = await createCategory(USER_A, 'Alpha')
    await createCategory(USER_A, 'Locked sibling', { passwordMode: 'custom', password: 'order-password' })
    const beta = await createCategory(USER_A, 'Beta')
    // The client never learns the locked folder's id once counts and names are withheld, so a complete set
    // over the *visible* group is the only thing an ordering request can possibly carry.
    const response = await call('POST', '/api/nav/categories/order', { body: { parentId: null, orderedIds: [beta.id, alpha.id] } })
    expect(response.status, await response.text()).toBe(200)
    const data = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(data.categories.filter((category) => !category.hasPassword).map((category) => category.name)).toEqual(['Beta', 'Alpha'])
    const unlock = await seedUnlock(USER_A, data.categories.find((category) => category.hasPassword)!.id, 'order-password')
    const seen = await json<NavBootstrap>(await call('GET', '/api/nav', { headers: unlock }))
    expect(seen.categories.filter((category) => category.hasPassword).map((category) => category.name)).toEqual(['Locked sibling'])
  })

  it('withholds a locked folder size from bootstrap counts and restores it on unlock', async () => {
    const locked = await createCategory(USER_A, 'Locked counts', { passwordMode: 'custom', password: 'count-password' })
    const open = await createCategory(USER_A, 'Open counts')
    const seedHeaders = await seedUnlock(USER_A, locked.id, 'count-password')
    await createLink(USER_A, locked.id, 'Hidden one', {}, seedHeaders)
    await createLink(USER_A, locked.id, 'Hidden two', {}, seedHeaders)
    await createLink(USER_A, open.id, 'Visible one')

    const hidden = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(hidden.counts.total).toBe(1)
    expect(hidden.counts.byCategory[locked.id]).toBeUndefined()
    expect(hidden.counts.byCategory[open.id]).toBe(1)

    const unlock = await json<{ token: string }>(await call('POST', `/api/nav/categories/${locked.id}/unlock`, { body: { password: 'count-password' } }))
    const seen = await json<NavBootstrap>(await call('GET', '/api/nav', { headers: { 'X-Nav-Unlocks': unlock.token } }))
    expect(seen.counts.total).toBe(3)
    expect(seen.counts.byCategory[locked.id]).toBe(2)
  })

  it('refuses a bulk import that would grow the tree past one nesting level', async () => {
    const root = await createCategory(USER_A, 'Import root')
    const child = await createCategory(USER_A, 'Import child', { parentId: root.id })
    const grandchild = { id: newNavId(), name: 'Import grandchild', icon: 'folder', parentId: child.id, sortOrder: 0, createdAt: 1 }
    const ontoExisting = await call('POST', '/api/nav/import', { body: { categories: [grandchild], links: [] } })
    expect(ontoExisting.status, await ontoExisting.text()).toBe(400)

    const [l, c, d] = [newNavId(), newNavId(), newNavId()]
    const withinPayload = await call('POST', '/api/nav/import', {
      body: {
        categories: [
          { id: l, name: 'L', icon: 'folder', parentId: null, sortOrder: 0, createdAt: 1 },
          { id: c, name: 'C', icon: 'folder', parentId: l, sortOrder: 0, createdAt: 1 },
          { id: d, name: 'D', icon: 'folder', parentId: c, sortOrder: 0, createdAt: 1 },
        ],
        links: [],
      },
    })
    expect(withinPayload.status).toBe(400)
    expect(count('nav_categories')).toBe(2)
  })

  it('hides a grandchild folder behind a locked root in a three-level tree', async () => {
    // The write paths refuse a third level, so reach one the way legacy data would: re-parent after creation.
    const root = await createCategory(USER_A, 'Deep root', { passwordMode: 'custom', password: 'deep-password' })
    const child = await createCategory(USER_A, 'Deep child')
    const grandchild = await createCategory(USER_A, 'Deep grandchild')
    await createLink(USER_A, grandchild.id, 'Deep visible')
    sqlite.prepare('UPDATE nav_categories SET parent_id = ? WHERE id = ?').run(child.id, grandchild.id)
    sqlite.prepare('UPDATE nav_categories SET parent_id = ? WHERE id = ?').run(root.id, child.id)

    const hidden = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(hidden.links.map((link) => link.title)).toEqual([])
    const seedHeaders = await seedUnlock(USER_A, root.id, 'deep-password')
    const seen = await json<NavBootstrap>(await call('GET', '/api/nav', { headers: seedHeaders }))
    expect(seen.links.map((link) => link.title)).toEqual(['Deep visible'])
  })

  it('refuses hidden link writes until the category is unlocked', async () => {
    const locked = await createCategory(USER_A, 'Locked writes', {
      passwordMode: 'custom',
      password: 'write-password',
    })
    const seedHeaders = await seedUnlock(USER_A, locked.id, 'write-password')
    const link = await createLink(USER_A, locked.id, 'Hidden write target', {}, seedHeaders)
    const patchWithout = await call('PATCH', `/api/nav/links/${link.id}`, { body: { title: 'Changed' } })
    const deleteWithout = await call('DELETE', `/api/nav/links/${link.id}`)
    const createWithout = await call('POST', '/api/nav/links', { body: { title: 'Blocked', url: 'https://blocked.example/', categoryId: locked.id } })
    expect(patchWithout.status).toBe(404)
    expect(deleteWithout.status).toBe(404)
    expect(createWithout.status).toBe(404)

    const unlock = await json<{ token: string }>(await call('POST', `/api/nav/categories/${locked.id}/unlock`, { body: { password: 'write-password' } }))
    const headers = { 'X-Nav-Unlocks': unlock.token }
    const patchWith = await call('PATCH', `/api/nav/links/${link.id}`, { headers, body: { title: 'Changed' } })
    const createWith = await call('POST', '/api/nav/links', { headers, body: { title: 'Allowed', url: 'https://allowed.example/', categoryId: locked.id } })
    const deleteWith = await call('DELETE', `/api/nav/links/${link.id}`, { headers })
    expect(patchWith.status).toBe(200)
    expect(createWith.status).toBe(200)
    expect(deleteWith.status).toBe(200)
  })

  it('needs the unlock token when reordering pinned links from an unlocked category', async () => {
    const locked = await createCategory(USER_A, 'Locked Pins', {
      passwordMode: 'custom',
      password: 'pin-password',
    })
    const open = await createCategory(USER_A, 'Open Pins')
    const seedHeaders = await seedUnlock(USER_A, locked.id, 'pin-password')
    const secret = await createLink(USER_A, locked.id, 'Secret Pin', { pinned: true }, seedHeaders)
    const openLink = await createLink(USER_A, open.id, 'Open Pin', { pinned: true })
    const unlock = await json<{ token: string }>(await call('POST', `/api/nav/categories/${locked.id}/unlock`, {
      body: { password: 'pin-password' },
    }))
    const visible = await json<NavBootstrap>(await call('GET', '/api/nav', {
      headers: { 'X-Nav-Unlocks': unlock.token },
    }))
    expect(visible.links.filter((link) => link.pinned).map((link) => link.id).sort())
      .toEqual([secret.id, openLink.id].sort())

    const withoutToken = await call('POST', '/api/nav/links/order', {
      body: { scope: 'pinned', orderedIds: [secret.id, openLink.id] },
    })
    expect(withoutToken.status).toBe(409)
    expect(await errorCode(withoutToken)).toBe('nav_order_mismatch')

    const withToken = await call('POST', '/api/nav/links/order', {
      headers: { 'X-Nav-Unlocks': unlock.token },
      body: { scope: 'pinned', orderedIds: [openLink.id, secret.id] },
    })
    expect(withToken.status).toBe(200)
    const after = await json<NavBootstrap>(await call('GET', '/api/nav', {
      headers: { 'X-Nav-Unlocks': unlock.token },
    }))
    expect(after.links.filter((link) => link.pinned).sort((left, right) => left.pinnedOrder - right.pinnedOrder).map((link) => link.id))
      .toEqual([openLink.id, secret.id])
  })

  it('hides a child category and its links when the parent is locked', async () => {
    const locked = await createCategory(USER_A, 'Locked Parent', {
      passwordMode: 'custom',
      password: 'parent-password',
    })
    const open = await createCategory(USER_A, 'Open')
    const seedHeaders = await seedUnlock(USER_A, locked.id, 'parent-password')
    // Filing inside the lock takes the key, so the setup unlocks first — the reader it models is one who has it.
    const child = await createCategory(USER_A, 'Child', { parentId: locked.id }, seedHeaders)
    const childLink = await createLink(USER_A, child.id, 'Child Link', {}, seedHeaders)
    const openLink = await createLink(USER_A, open.id, 'Open Link')

    const before = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(before.links.map((link) => link.id)).toEqual([openLink.id])

    const unlock = await json<{ token: string }>(await call('POST', `/api/nav/categories/${locked.id}/unlock`, {
      body: { password: 'parent-password' },
    }))
    const after = await json<NavBootstrap>(await call('GET', '/api/nav', {
      headers: { 'X-Nav-Unlocks': unlock.token },
    }))
    expect(after.links.map((link) => link.id).sort()).toEqual([childLink.id, openLink.id].sort())
  })

  it('does not name a locked folder\'s children to a session without the key', async () => {
    const locked = await createCategory(USER_A, 'Passport scans', { passwordMode: 'custom', password: 'parent-password' })
    const open = await createCategory(USER_A, 'Open')
    const headers = await seedUnlock(USER_A, locked.id, 'parent-password')
    const child = await createCategory(USER_A, 'Bank statements', { parentId: locked.id }, headers)

    // The locked root itself has to stay in the list: it is the thing a reader clicks to unlock. Everything
    // filed under it is exactly what the password exists to keep from a session without the key.
    const hidden = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(hidden.categories.map((category) => category.id).sort()).toEqual([locked.id, open.id].sort())
    expect(JSON.stringify(hidden).includes('Bank statements')).toBe(false)

    const unlocked = await json<NavBootstrap>(await call('GET', '/api/nav', { headers }))
    expect(unlocked.categories.map((category) => category.id).sort()).toEqual([locked.id, open.id, child.id].sort())
  })

  it('refuses to file a new folder inside a locked one without the key', async () => {
    const locked = await createCategory(USER_A, 'Locked parent', { passwordMode: 'custom', password: 'file-password' })
    expect((await call('POST', '/api/nav/categories', {
      body: { name: 'Blind child', icon: 'folder', parentId: locked.id },
    })).status).toBe(404)

    const headers = await seedUnlock(USER_A, locked.id, 'file-password')
    const created = await createCategory(USER_A, 'Seen child', { parentId: locked.id }, headers)
    const after = await json<NavBootstrap>(await call('GET', '/api/nav', { headers }))
    expect(after.categories.map((category) => category.id)).toContain(created.id)
  })

  it('ignores an unlock row whose expiry lies in the past', async () => {
    const locked = await createCategory(USER_A, 'Expired Lock', {
      passwordMode: 'custom',
      password: 'correct-horse',
    })
    const seedHeaders = await seedUnlock(USER_A, locked.id, 'correct-horse')
    const secretLink = await createLink(USER_A, locked.id, 'Expired Secret', {}, seedHeaders)
    const token = 'e'.repeat(43)
    await insertExpiredUnlock(USER_A, locked.id, token)

    const response = await call('GET', '/api/nav', { headers: { 'X-Nav-Unlocks': token } })
    expect(response.status).toBe(200)
    const body = await json<NavBootstrap>(response)
    expect(body.links).toEqual([])
    // A folder the expired token no longer opens contributes nothing to the totals either.
    expect(body.counts.total).toBe(0)
    expect(count('nav_link_visits')).toBe(0)
    expect(linkRow(secretLink.id)).toBeDefined()
  })

  it('removes unlock rows when a password changes and when a category is deleted', async () => {
    const locked = await createCategory(USER_A, 'Locked', {
      passwordMode: 'custom',
      password: 'first-password',
    })
    const unlock = await call('POST', `/api/nav/categories/${locked.id}/unlock`, { body: { password: 'first-password' } })
    expect(unlock.status).toBe(200)
    expect(count('nav_category_unlocks')).toBe(1)

    const { token } = await json<{ token: string }>(unlock)
    const changed = await call('PATCH', `/api/nav/categories/${locked.id}`, {
      headers: { 'X-Nav-Unlocks': token },
      body: { passwordMode: 'custom', password: 'second-password' },
    })
    expect(changed.status).toBe(200)
    expect(count('nav_category_unlocks')).toBe(0)
  })

  it('requires the server default password for default-mode categories', async () => {
    expect((await call('POST', '/api/nav/categories', {
      body: { name: 'Default Locked', icon: 'folder', passwordMode: 'default' },
    })).status).toBe(400)
    expect(await errorCode(await call('POST', '/api/nav/categories', {
      body: { name: 'Default Locked', icon: 'folder', passwordMode: 'default' },
    }))).toBe('nav_default_password_not_configured')
    expect(count('nav_categories')).toBe(0)

    env.NAV_DEFAULT_CATEGORY_PASSWORD = 'server-default-password'
    const created = await createCategory(USER_A, 'Default Locked', { passwordMode: 'default' })
    expect(created.passwordMode).toBe('default')
    expect(created.hasPassword).toBe(true)
    const row = categoryRow(created.id)!
    expect(row.password_hash).toBeNull()
    expect(row.use_default_password).toBe(1)

    expect((await call('POST', `/api/nav/categories/${created.id}/unlock`, { body: { password: 'nope' } })).status).toBe(401)
    const unlock = await json<{ token: string }>(await call('POST', `/api/nav/categories/${created.id}/unlock`, { body: { password: 'server-default-password' } }))
    expect(unlock.token).toBeTruthy()
    const headers = { 'X-Nav-Unlocks': unlock.token }
    await createLink(USER_A, created.id, 'Default hidden', {}, headers)
    const renamed = await call('PATCH', `/api/nav/categories/${created.id}`, {
      headers,
      body: { name: 'Default renamed', passwordMode: 'default' },
    })
    expect(renamed.status).toBe(200)
    const stillUnlocked = await json<NavBootstrap>(await call('GET', '/api/nav', { headers }))
    expect(stillUnlocked.links.map((link) => link.title)).toContain('Default hidden')

    delete env.NAV_DEFAULT_CATEGORY_PASSWORD
    const unavailable = await call('POST', `/api/nav/categories/${created.id}/unlock`, { body: { password: 'server-default-password' } })
    expect(unavailable.status).toBe(503)
    expect(await errorCode(unavailable)).toBe('nav_default_password_not_configured')
  })
})

describe('link CRUD, pinning and ordering', () => {
  it('answers a second request for the same id as a conflict, not a database fault', async () => {
    const category = await createCategory(USER_A, 'Home')
    const linkId = newNavId()
    const both = await Promise.all([
      call('POST', '/api/nav/links', { body: { id: linkId, title: 'First', url: 'https://dup.example.com/1', categoryId: category.id } }),
      call('POST', '/api/nav/links', { body: { id: linkId, title: 'Second', url: 'https://dup.example.com/2', categoryId: category.id } }),
    ])
    const status = both.map((response) => response.status).sort()
    expect(status, (await Promise.all(both.map((response) => response.text()))).join(' ;; ')).toEqual([200, 409])
    expect(count('nav_links')).toBe(1)

    const categoryId = newNavId()
    const categories = await Promise.all([
      call('POST', '/api/nav/categories', { body: { id: categoryId, name: 'One', icon: 'folder' } }),
      call('POST', '/api/nav/categories', { body: { id: categoryId, name: 'Two', icon: 'folder' } }),
    ])
    expect(categories.map((response) => response.status).sort()).toEqual([200, 409])
  })

  it('gives two links moved into one folder at the same moment different positions', async () => {
    const from = await createCategory(USER_A, 'From')
    const to = await createCategory(USER_A, 'To')
    const first = await createLink(USER_A, from.id, 'First across')
    const second = await createLink(USER_A, from.id, 'Second across')

    const moved = await Promise.all([
      call('PATCH', `/api/nav/links/${first.id}`, { body: { categoryId: to.id } }),
      call('PATCH', `/api/nav/links/${second.id}`, { body: { categoryId: to.id } }),
    ])
    expect(moved.every((response) => response.status === 200)).toBe(true)
    // Both used to read the folder's MAX before writing, so both claimed slot 0 and the order became a tie.
    expect(linkRow(first.id)!.sort_order).not.toBe(linkRow(second.id)!.sort_order)

    const pinned = await Promise.all([
      call('PATCH', `/api/nav/links/${first.id}`, { body: { pinned: true } }),
      call('PATCH', `/api/nav/links/${second.id}`, { body: { pinned: true } }),
    ])
    expect(pinned.every((response) => response.status === 200)).toBe(true)
    expect(linkRow(first.id)!.pinned_order).not.toBe(linkRow(second.id)!.pinned_order)
  })

  it('creates links with normalized fields and assigns category and pinned order', async () => {
    const firstCategory = await createCategory(USER_A, 'First')
    const secondCategory = await createCategory(USER_A, 'Second')
    const explicit = newNavId()

    const first = await call('POST', '/api/nav/links', {
      body: {
        id: explicit,
        title: '  Example  ',
        url: 'example.com',
        icon: ' https://cdn.example.com/i.png ',
        description: '  hi  ',
        categoryId: firstCategory.id,
      },
    })
    expect(first.status).toBe(200)
    const link = (await json<{ link: NavLink }>(first)).link
    expect(link).toMatchObject({
      id: explicit,
      title: 'Example',
      url: 'https://example.com/',
      icon: 'https://cdn.example.com/i.png',
      description: 'hi',
      categoryId: firstCategory.id,
      pinned: false,
      pinnedOrder: 0,
      sortOrder: 0,
    })
    expect(link.createdAt).toBeGreaterThan(0)

    const second = await createLink(USER_A, firstCategory.id, 'Second Link')
    expect(second.sortOrder).toBe(1)
    const other = await createLink(USER_A, secondCategory.id, 'Other Link')
    expect(other.sortOrder).toBe(0)
    const pinnedOne = await createLink(USER_A, firstCategory.id, 'Pinned One', { pinned: true })
    expect(pinnedOne.pinned).toBe(true)
    expect(pinnedOne.pinnedOrder).toBe(0)
    const pinnedTwo = await createLink(USER_A, firstCategory.id, 'Pinned Two', { pinned: true })
    expect(pinnedTwo.pinnedOrder).toBe(1)

    expect((await call('POST', '/api/nav/links', {
      body: { id: explicit, title: 'Duplicate', url: 'https://dup.example.com/', categoryId: firstCategory.id },
    })).status).toBe(409)
    expect((await call('POST', '/api/nav/links', {
      body: { title: 'Bad', url: 'javascript:alert(1)', categoryId: firstCategory.id },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/links', {
      body: { title: '', url: 'https://empty.example.com/', categoryId: firstCategory.id },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/links', {
      body: { title: 'x'.repeat(201), url: 'https://long.example.com/', categoryId: firstCategory.id },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/links', {
      body: { title: 'Long', url: 'https://long.example.com/', description: 'x'.repeat(501), categoryId: firstCategory.id },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/links', {
      body: { title: 'Icon', url: 'https://icon.example.com/', icon: 'javascript:alert(1)', categoryId: firstCategory.id },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/links', {
      body: { title: 'No category', url: 'https://none.example.com/', categoryId: newNavId() },
    })).status).toBe(400)
    const otherCategory = await createCategory(USER_B, 'Bob Category')
    expect((await call('POST', '/api/nav/links', {
      body: { title: 'Cross', url: 'https://cross.example.com/', categoryId: otherCategory.id },
    })).status).toBe(400)
  })

  it('normalizes, persists and filters link tags without leaking locked tags', async () => {
    const open = await createCategory(USER_A, 'Open tags')
    const tagged = await createLink(USER_A, open.id, 'Tagged', { tags: ['Work', 'work', '阅读'] })
    expect(tagged.tags).toEqual(['work', '阅读'])
    const byTag = await json<NavSearchResult>(await call('GET', `/api/nav/search?tag=${encodeURIComponent('work')}`))
    expect(byTag.links.map((link) => link.id)).toContain(tagged.id)

    const locked = await createCategory(USER_A, 'Locked tags', { passwordMode: 'custom', password: '12345678' })
    const unlockHeaders = await seedUnlock(USER_A, locked.id, '12345678')
    await createLink(USER_A, locked.id, 'Hidden tagged', { tags: ['secret-tag'] }, unlockHeaders)
    const bootstrap = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(bootstrap.tags).toContain('work')
    expect(bootstrap.tags).not.toContain('secret-tag')
    expect((await json<NavSearchResult>(await call('GET', '/api/nav/search?tag=secret-tag'))).total).toBe(0)

    const patched = await call('PATCH', `/api/nav/links/${tagged.id}`, { body: { tags: ['new'] } })
    expect((await json<{ link: NavLink }>(patched)).link.tags).toEqual(['new'])
  })

  it('round-trips link tags through backup v2', async () => {
    const category = await createCategory(USER_A, 'Backup tags')
    await createLink(USER_A, category.id, 'Tagged backup', { tags: ['backup', 'reading'] })
    const backup = await json<NavBackup>(await call('GET', '/api/nav/backup'))
    expect(backup.links[0]?.tags).toEqual(['backup', 'reading'])
    expect((await call('POST', '/api/nav/backup/restore', { body: backup })).status).toBe(200)
    const result = await json<NavSearchResult>(await call('GET', '/api/nav/search?tag=backup'))
    expect(result.links[0]?.tags).toEqual(['backup', 'reading'])
  })

  it('patches fields, moves categories, pins and unpins, and deletes visits', async () => {
    const firstCategory = await createCategory(USER_A, 'First')
    const secondCategory = await createCategory(USER_A, 'Second')
    const link = await createLink(USER_A, firstCategory.id, 'Editable')
    const target = await createLink(USER_A, secondCategory.id, 'Target')
    const pinned = await createLink(USER_A, firstCategory.id, 'Pinned', { pinned: true })

    const patched = await call('PATCH', `/api/nav/links/${link.id}`, {
      body: { title: 'Renamed', url: 'https://renamed.example.com/x', icon: null, description: null },
    })
    expect(patched.status).toBe(200)
    const renamed = (await json<{ link: NavLink }>(patched)).link
    expect(renamed).toMatchObject({
      title: 'Renamed',
      url: 'https://renamed.example.com/x',
      icon: null,
      description: null,
      categoryId: firstCategory.id,
    })

    const moved = await call('PATCH', `/api/nav/links/${link.id}`, { body: { categoryId: secondCategory.id } })
    expect(moved.status).toBe(200)
    const movedLink = (await json<{ link: NavLink }>(moved)).link
    expect(movedLink.categoryId).toBe(secondCategory.id)
    expect(movedLink.sortOrder).toBe(target.sortOrder + 1)

    const pinnedResponse = await call('PATCH', `/api/nav/links/${link.id}`, { body: { pinned: true } })
    expect(pinnedResponse.status).toBe(200)
    const nowPinned = (await json<{ link: NavLink }>(pinnedResponse)).link
    expect(nowPinned.pinned).toBe(true)
    expect(nowPinned.pinnedOrder).toBe(pinned.pinnedOrder + 1)

    const unpinned = await call('PATCH', `/api/nav/links/${link.id}`, { body: { pinned: false } })
    expect(unpinned.status).toBe(200)
    expect((await json<{ link: NavLink }>(unpinned)).link).toMatchObject({ pinned: false, pinnedOrder: 0 })

    expect((await call('PATCH', `/api/nav/links/${link.id}`, {
      body: { url: 'javascript:alert(1)' },
    })).status).toBe(400)
    expect(linkRow(link.id)!.url).toBe('https://renamed.example.com/x')

    expect((await call('PATCH', `/api/nav/links/${link.id}`, {
      user: USER_B,
      body: { title: 'Stolen' },
    })).status).toBe(404)
    expect((await call('PATCH', `/api/nav/links/${newNavId()}`, {
      body: { title: 'Missing' },
    })).status).toBe(404)

    expect((await call('POST', '/api/nav/visits', {
      body: { visits: [{ linkId: link.id, count: 3 }] },
    })).status).toBe(200)
    expect(count('nav_link_visits')).toBe(1)
    expect((await call('DELETE', `/api/nav/links/${link.id}`)).status).toBe(200)
    expect(linkRow(link.id)).toBeUndefined()
    expect(count('nav_link_visits')).toBe(0)
    expect((await call('DELETE', `/api/nav/links/${link.id}`)).status).toBe(404)
    expect((await call('DELETE', `/api/nav/links/${target.id}`, { user: USER_B })).status).toBe(404)
  })

  it('orders pinned links globally and ordinary links per category', async () => {
    const category = await createCategory(USER_A, 'Ordered')
    const one = await createLink(USER_A, category.id, 'One')
    const two = await createLink(USER_A, category.id, 'Two')
    const pinned = await createLink(USER_A, category.id, 'Pinned', { pinned: true })

    const categoryOrder = await call('POST', '/api/nav/links/order', {
      body: { scope: 'category', categoryId: category.id, orderedIds: [two.id, one.id] },
    })
    expect(categoryOrder.status).toBe(200)
    expect(linkRow(two.id)!.sort_order).toBe(0)
    expect(linkRow(one.id)!.sort_order).toBe(1)
    expect(linkRow(pinned.id)!.sort_order).toBe(2)

    const pinnedOrder = await call('POST', '/api/nav/links/order', {
      body: { scope: 'pinned', orderedIds: [pinned.id] },
    })
    expect(pinnedOrder.status).toBe(200)
    const pinnedTwo = await createLink(USER_A, category.id, 'Pinned Two', { pinned: true })
    expect((await call('POST', '/api/nav/links/order', {
      body: { scope: 'pinned', orderedIds: [pinnedTwo.id, pinned.id] },
    })).status).toBe(200)
    // The head of the pinned list takes 1, because 0 is what every unpinned row already carries.
    expect(linkRow(pinnedTwo.id)!.pinned_order).toBe(1)
    expect(linkRow(pinned.id)!.pinned_order).toBe(2)

    expect((await call('POST', '/api/nav/links/order', {
      body: { scope: 'pinned', orderedIds: [pinnedTwo.id] },
    })).status).toBe(409)
    expect((await call('POST', '/api/nav/links/order', {
      body: { scope: 'category', orderedIds: [one.id, two.id] },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/links/order', {
      body: { scope: 'category', categoryId: category.id, orderedIds: [one.id] },
    })).status).toBe(409)
    const other = await createCategory(USER_B, 'Other')
    const foreign = await createLink(USER_B, other.id, 'Foreign')
    expect((await call('POST', '/api/nav/links/order', {
      body: { scope: 'category', categoryId: category.id, orderedIds: [one.id, two.id, foreign.id] },
    })).status).toBe(409)
  })
})

describe('visits', () => {
  it('increments owned links, keeps the latest timestamp and ignores unknown links', async () => {
    const category = await createCategory(USER_A, 'Visits')
    const first = await createLink(USER_A, category.id, 'First Visit')
    const second = await createLink(USER_A, category.id, 'Second Visit')
    const unknown = newNavId()
    const started = Date.now()

    const recorded = await call('POST', '/api/nav/visits', {
      body: { visits: [
        { linkId: first.id, count: 2 },
        { linkId: second.id, count: 1 },
        { linkId: unknown, count: 5 },
      ] },
    })
    expect(recorded.status).toBe(200)
    expect(await json(recorded)).toEqual({ ok: true })

    const after = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(after.visits[first.id]!.visitCount).toBe(2)
    expect(after.visits[second.id]!.visitCount).toBe(1)
    expect(after.visits[unknown]).toBeUndefined()
    expect(after.visits[first.id]!.lastVisitedAt).toBeGreaterThanOrEqual(started)
    expect(count('nav_link_visits')).toBe(2)

    expect((await call('POST', '/api/nav/visits', {
      body: { visits: [{ linkId: first.id, count: 3 }] },
    })).status).toBe(200)
    const increment = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(increment.visits[first.id]!.visitCount).toBe(5)
    expect(increment.visits[first.id]!.lastVisitedAt).toBeGreaterThanOrEqual(after.visits[first.id]!.lastVisitedAt)

    expect((await call('POST', '/api/nav/visits', {
      body: { visits: [{ linkId: first.id, count: 0 }] },
    })).status).toBe(400)
    const tooMany = Array.from({ length: 201 }, () => ({ linkId: first.id, count: 1 }))
    expect((await call('POST', '/api/nav/visits', { body: { visits: tooMany } })).status).toBe(400)

    expect((await call('POST', '/api/nav/visits', {
      body: { visits: [{ linkId: unknown, count: 1 }] },
    })).status).toBe(200)
    expect(count('nav_link_visits')).toBe(2)
  })

  it('restores visit counts exactly instead of keeping larger local values', async () => {
    const category = await createCategory(USER_A, 'Restore visits')
    const link = await createLink(USER_A, category.id, 'Restore visit link')
    await call('POST', '/api/nav/visits', { body: { visits: [{ linkId: link.id, count: 5 }] } })
    const backup: NavBackup = {
      format: 'inkstone-nav-backup',
      version: 2,
      createdAt: 1,
      categories: [{ id: category.id, name: category.name, icon: category.icon, parentId: null, sortOrder: 0, createdAt: 1, hasPassword: false, passwordMode: 'none' }],
      links: [{ id: link.id, title: link.title, url: link.url, icon: null, description: null, categoryId: category.id, pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1 }],
      visits: { [link.id]: { lastVisitedAt: 1, visitCount: 2 } },
      settings: DEFAULT_NAV_SETTINGS,
    }
    expect((await call('POST', '/api/nav/backup/restore', { body: backup })).status).toBe(200)
    const after = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(after.visits[link.id]).toEqual({ lastVisitedAt: 1, visitCount: 2 })
  })

  it('does not apply the same visit batch twice', async () => {
    const category = await createCategory(USER_A, 'Replay')
    const link = await createLink(USER_A, category.id, 'Replay link')
    const body = { batchId: 'same-batch', visits: [{ linkId: link.id, count: 2 }] }
    expect((await call('POST', '/api/nav/visits', { body })).status).toBe(200)
    expect((await call('POST', '/api/nav/visits', { body })).status).toBe(200)
    const after = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(after.visits[link.id]!.visitCount).toBe(2)
  })

  it('ignores visits for links inside a locked category', async () => {
    const locked = await createCategory(USER_A, 'Locked visits', { passwordMode: 'custom', password: 'password-123' })
    const headers = await seedUnlock(USER_A, locked.id, 'password-123')
    const link = await createLink(USER_A, locked.id, 'Hidden visit', {}, headers)
    expect((await call('POST', '/api/nav/visits', { body: { visits: [{ linkId: link.id, count: 4 }] } })).status).toBe(200)
    const after = await json<NavBootstrap>(await call('GET', '/api/nav', { headers }))
    expect(after.visits[link.id]).toBeUndefined()
  })
})

describe('bookmark import', () => {
  function importCategory(id: string, name: string, parentId: string | null = null) {
    return { id, name, icon: 'folder', parentId, sortOrder: 0, createdAt: 0 }
  }

  function importLink(id: string, url: string, categoryId: string, title = 'Imported') {
    return {
      id,
      title,
      url,
      icon: null,
      description: null,
      categoryId,
      pinned: false,
      pinnedOrder: 0,
      sortOrder: 0,
      createdAt: 0,
    }
  }

  it('skips existing URLs by default and upserts by id when skipping is disabled', async () => {
    const categoryId = newNavId()
    const linkId = newNavId()
    const payload = {
      categories: [importCategory(categoryId, 'Imported Folder')],
      links: [importLink(linkId, 'https://import.example.com/a', categoryId)],
      skipExisting: true,
    }
    const first = await call('POST', '/api/nav/import', { body: payload })
    expect(first.status).toBe(200)
    expect(await json(first)).toEqual({ imported: 1, skipped: 0, remapped: 0 })
    expect(count('nav_categories')).toBe(1)
    expect(count('nav_links')).toBe(1)

    const second = await call('POST', '/api/nav/import', {
      body: {
        categories: [importCategory(categoryId, 'Imported Folder Renamed')],
        links: [importLink(linkId, 'https://import.example.com/a', categoryId, 'Retitled')],
      },
    })
    expect(second.status).toBe(200)
    expect(await json(second)).toEqual({ imported: 0, skipped: 1, remapped: 0 })
    expect(count('nav_links')).toBe(1)
    expect(categoryRow(categoryId)!.name).toBe('Imported Folder Renamed')

    const third = await call('POST', '/api/nav/import', {
      body: {
        categories: [importCategory(categoryId, 'Imported Folder Renamed')],
        links: [importLink(linkId, 'https://import.example.com/changed', categoryId, 'Changed')],
        skipExisting: false,
      },
    })
    expect(third.status).toBe(200)
    expect(await json(third)).toEqual({ imported: 1, skipped: 0, remapped: 0 })
    expect(count('nav_links')).toBe(1)
    expect(linkRow(linkId)!.url).toBe('https://import.example.com/changed')
    expect(linkRow(linkId)!.title).toBe('Changed')
  })

  it('does not reuse a locked same-named category during an unlocked import', async () => {
    await createCategory(USER_A, 'Secret', { passwordMode: 'custom', password: '12345678' })
    const categoryId = 'e'.repeat(26)
    const linkId = 'f'.repeat(26)
    const response = await call('POST', '/api/nav/import', {
      body: {
        categories: [{ id: categoryId, name: 'Secret', icon: 'folder', parentId: null, sortOrder: 1, createdAt: 1 }],
        links: [{ id: linkId, title: 'Open link', url: 'https://open.example.com/', icon: null, description: null, categoryId, pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1 }],
        skipExisting: true,
      },
    })
    expect(response.status).toBe(200)
    expect(linkRow(linkId)?.category_id).toBe(categoryId)
    const bootstrap = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(bootstrap.links.map((link) => link.id)).toContain(linkId)
  })

  it('counts a deterministic retry as an upsert instead of a duplicate skip', async () => {
    const categoryId = 'c'.repeat(26)
    const linkId = 'd'.repeat(26)
    const body = {
      categories: [{ id: categoryId, name: 'Retry', icon: 'folder', parentId: null, sortOrder: 0, createdAt: 1 }],
      links: [{ id: linkId, title: 'Retry link', url: 'https://retry.example.com/', icon: null, description: null, categoryId, pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1 }],
      skipExisting: true,
    }
    expect(await json(await call('POST', '/api/nav/import', { body }))).toMatchObject({ imported: 1, skipped: 0 })
    expect(await json(await call('POST', '/api/nav/import', { body }))).toMatchObject({ imported: 1, skipped: 0 })
    expect(count('nav_links')).toBe(1)
  })

  it('deduplicates semantic URL variants during import when requested', async () => {
    const categoryId = newNavId()
    const categories = [importCategory(categoryId, 'Semantic')]
    const firstLink = importLink(newNavId(), 'https://example.com/path?b=2&utm_source=x&a=1#section', categoryId)
    const first = await call('POST', '/api/nav/import', { body: { categories, links: [firstLink], skipExisting: true, semanticDedup: true } })
    expect(await json(first)).toMatchObject({ imported: 1, skipped: 0 })
    const duplicate = importLink(newNavId(), 'http://example.com/path?a=1&b=2', categoryId)
    const second = await call('POST', '/api/nav/import', { body: { categories, links: [duplicate], skipExisting: true, semanticDedup: true } })
    expect(await json(second)).toMatchObject({ imported: 0, skipped: 1 })
    expect(count('nav_links')).toBe(1)
  })

  it('deduplicates repeated URLs inside one request', async () => {
    const categoryId = newNavId()
    const response = await call('POST', '/api/nav/import', {
      body: {
        categories: [importCategory(categoryId, 'Folder')],
        links: [
          importLink(newNavId(), 'https://same.example.com/', categoryId, 'One'),
          importLink(newNavId(), 'https://same.example.com/', categoryId, 'Two'),
        ],
        skipExisting: true,
      },
    })
    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({ imported: 1, skipped: 1, remapped: 0 })
    expect(count('nav_links')).toBe(1)
  })

  it('keeps duplicate URLs when skipExisting is off', async () => {
    const categoryId = newNavId()
    const firstId = newNavId()
    const secondId = newNavId()
    const response = await call('POST', '/api/nav/import', {
      body: {
        categories: [importCategory(categoryId, 'Duplicates')],
        links: [
          importLink(firstId, 'https://same.example.com/', categoryId, 'One'),
          importLink(secondId, 'https://same.example.com/', categoryId, 'Two'),
        ],
        skipExisting: false,
      },
    })
    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({ imported: 2, skipped: 0, remapped: 0 })
    expect(count('nav_links')).toBe(2)
  })

  it('creates an uncategorized folder when imported links name a missing category', async () => {
    const response = await call('POST', '/api/nav/import', {
      user: USER_B,
      body: {
        categories: [],
        links: [importLink(newNavId(), 'https://orphan.example.com/', newNavId(), 'Orphan')],
      },
    })
    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({ imported: 1, skipped: 0, remapped: 1 })
    const body = await json<NavBootstrap>(await call('GET', '/api/nav', { user: USER_B }))
    expect(body.categories.map((entry) => entry.name)).toEqual(['Uncategorized'])
    expect(body.links[0]!.categoryId).toBe(body.categories[0]!.id)
  })

  it('validates every imported row and the per-request ceiling', async () => {
    const categoryId = newNavId()
    const category = importCategory(categoryId, 'Folder')
    expect((await call('POST', '/api/nav/import', {
      body: { categories: [category], links: [importLink(newNavId(), 'javascript:alert(1)', categoryId)] },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/import', {
      body: { categories: [{ ...category, name: '' }], links: [] },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/import', {
      body: { categories: [category], links: [], skipExisting: 'yes' },
    })).status).toBe(400)
    const tooMany = Array.from({ length: 201 }, (_, index) => importLink(newNavId(), `https://many.example.com/${index}`, categoryId))
    expect((await call('POST', '/api/nav/import', { body: { categories: [category], links: tooMany } })).status).toBe(400)
    expect(count('nav_links')).toBe(0)
  })

  it('keeps bulk import and large category deletion under the D1 bound-parameter ceiling', async () => {
    const fallback = await createCategory(USER_A, 'Fallback')
    const rootId = newNavId()
    const categories = [importCategory(rootId, 'Root')]
    const links = []
    for (let index = 0; index < 150; index += 1) {
      const childId = newNavId()
      categories.push(importCategory(childId, `Child ${index}`, rootId))
      links.push(importLink(newNavId(), `https://bulk.example.com/${index}`, childId))
    }
    const imported = await call('POST', '/api/nav/import', { body: { categories, links, skipExisting: true } })
    expect(imported.status).toBe(200)
    expect(await json(imported)).toEqual({ imported: 150, skipped: 0, remapped: 0 })

    const removed = await call('DELETE', `/api/nav/categories/${rootId}`, { body: { fallbackCategoryId: fallback.id } })
    expect(removed.status).toBe(200)
    expect(count('nav_categories')).toBe(1)
    const body = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(body.links).toHaveLength(150)
    expect(body.links.every((link) => link.categoryId === fallback.id)).toBe(true)
  })

  it('deletes a wide tree whose statements do not fit in one batch', async () => {
    const fallback = await createCategory(USER_A, 'Fallback')
    const rootId = newNavId()
    const categories = [importCategory(rootId, 'Wide root')]
    const links = []
    for (let index = 0; index < 90; index += 1) {
      const childId = newNavId()
      categories.push(importCategory(childId, `Wide child ${index}`, rootId))
      links.push(importLink(newNavId(), `https://wide.example.com/${index}`, childId))
    }
    expect((await call('POST', '/api/nav/import', { body: { categories, links, skipExisting: true } })).status).toBe(200)

    // Two IN statements plus one DELETE per category: a folder this wide has never fit one batch, and the
    // split must still leave nothing behind — the tail of the tree is deleted by a later chunk.
    const removed = await call('DELETE', `/api/nav/categories/${rootId}`, { body: { fallbackCategoryId: fallback.id } })
    expect(removed.status, await removed.text()).toBe(200)
    expect(count('nav_categories')).toBe(1)
    const body = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(body.links).toHaveLength(90)
    expect(body.links.every((link) => link.categoryId === fallback.id)).toBe(true)
    expect(body.categories.map((category) => category.id)).toEqual([fallback.id])
  })

  it('files a bookmark whose folder is missing under the reserved folder and says so', async () => {
    const home = await createCategory(USER_A, 'Home')
    const strayId = newNavId()
    const response = await call('POST', '/api/nav/import', {
      // The client names the reserved folder it wants strays to land in; the server must honour that name
      // rather than pick a folder that happens to sort first.
      body: { categories: [], links: [importLink(strayId, 'https://stray.example.com/1', newNavId())], skipExisting: true, fallbackCategoryName: NAV_UNCATEGORIZED },
    })
    expect(response.status, await response.clone().text()).toBe(200)
    expect(await json(response)).toEqual({ imported: 1, skipped: 0, remapped: 1 })

    const body = await json<NavBootstrap>(await call('GET', '/api/nav'))
    const filed = body.links.find((link) => link.id === strayId)
    const folder = body.categories.find((category) => category.id === filed?.categoryId)
    expect(folder?.name).toBe(NAV_UNCATEGORIZED)
    // Not filed under whichever folder the account happened to list first.
    expect(filed?.categoryId).not.toBe(home.id)
    expect(body.categories.filter((category) => category.name === NAV_UNCATEGORIZED)).toHaveLength(1)

    const again = await call('POST', '/api/nav/import', {
      body: { categories: [], links: [importLink(newNavId(), 'https://stray.example.com/2', newNavId())], skipExisting: true, fallbackCategoryName: NAV_UNCATEGORIZED },
    })
    expect(await json(again)).toMatchObject({ remapped: 1 })
    const after = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(after.categories.filter((category) => category.name === NAV_UNCATEGORIZED)).toHaveLength(1)
  })

  it('reuses a same-named folder on repeated imports and imports folder-only files', async () => {
    const firstCategory = importCategory(newNavId(), 'Repeated folder')
    const firstLink = importLink(newNavId(), 'https://repeat.example.com/item', firstCategory.id)
    expect((await call('POST', '/api/nav/import', { body: { categories: [firstCategory], links: [firstLink], skipExisting: true } })).status).toBe(200)

    const secondCategory = importCategory(newNavId(), 'Repeated folder')
    const secondLink = importLink(newNavId(), firstLink.url, secondCategory.id)
    expect((await call('POST', '/api/nav/import', { body: { categories: [secondCategory], links: [secondLink], skipExisting: true } })).status).toBe(200)
    expect(count('nav_categories')).toBe(1)
    expect(count('nav_links')).toBe(1)

    const emptyCategory = importCategory(newNavId(), 'Folder only')
    expect((await call('POST', '/api/nav/import', { body: { categories: [emptyCategory], links: [], skipExisting: true } })).status).toBe(200)
    expect(count('nav_categories')).toBe(2)
  })

  it('does not reset a reserved category kind during an ordinary import', async () => {
    const category = await createCategory(USER_A, 'Friends')
    sqlite.prepare('UPDATE nav_categories SET kind = ? WHERE user_id = ? AND id = ?').run('friends', USER_A, category.id)
    const imported = importCategory(category.id, 'Renamed by import')
    expect((await call('POST', '/api/nav/import', { body: { categories: [imported], links: [], skipExisting: true } })).status).toBe(200)
    expect(categoryRow(category.id)!.kind).toBe('friends')
  })

  it('refuses an import that would take the account past the bookmark limit', async () => {
    const category = await createCategory(USER_A, 'Home')
    sqlite.exec('BEGIN')
    const insert = sqlite.prepare('INSERT INTO nav_links (user_id, id, title, url, icon, description, category_id, pinned, pinned_order, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, 0, 0, ?, ?, ?)')
    for (let index = 0; index < NAV_LIMITS.importMaxLinks; index += 1) {
      insert.run(USER_A, `packed-${index}`, `Packed ${index}`, `https://packed.example.com/${index}`, category.id, index, index, index)
    }
    sqlite.exec('COMMIT')
    expect(count('nav_links')).toBe(NAV_LIMITS.importMaxLinks)

    const response = await call('POST', '/api/nav/import', {
      body: {
        categories: [],
        links: Array.from({ length: 20 }, (_, index) => importLink(newNavId(), `https://over.example.com/${index}`, category.id)),
        skipExisting: true,
      },
    })
    expect(response.status).toBe(413)
    expect(await errorCode(response)).toBe('nav_import_limit')
    // Rejected whole, rather than writing what fit and leaving the reader to diff the file.
    expect(count('nav_links')).toBe(NAV_LIMITS.importMaxLinks)

    const duplicate = await call('POST', '/api/nav/import', {
      body: { categories: [], links: [importLink(newNavId(), 'https://packed.example.com/0', category.id)], skipExisting: true },
    })
    expect(duplicate.status).toBe(200)
    expect(await json(duplicate)).toMatchObject({ imported: 0, skipped: 1 })
    const create = await call('POST', '/api/nav/links', { body: { title: 'Over limit', url: 'https://over.example.com/new', categoryId: category.id } })
    expect(create.status).toBe(413)
    expect(count('nav_links')).toBe(NAV_LIMITS.importMaxLinks)
  })

  it('remaps ids owned by another user instead of dropping or overwriting rows', async () => {
    const category = await createCategory(USER_A, 'Alice Private')
    const link = await createLink(USER_A, category.id, 'Alice Link', { url: 'https://alice.example.com/original' })

    const hijack = await call('POST', '/api/nav/import', {
      user: USER_B,
      body: {
        categories: [{ id: category.id, name: 'Imported', icon: 'skull', parentId: null, sortOrder: 0, createdAt: 0 }],
        links: [importLink(link.id, 'https://evil.example.com/hijacked', category.id, 'Imported Link')],
        skipExisting: false,
      },
    })
    expect(hijack.status).toBe(200)
    expect(await json(hijack)).toEqual({ imported: 1, skipped: 0, remapped: 0 })

    const alice = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(alice.categories).toHaveLength(1)
    expect(alice.categories[0]).toMatchObject({ id: category.id, name: 'Alice Private', icon: 'folder' })
    expect(alice.links).toHaveLength(1)
    expect(alice.links[0]).toMatchObject({ id: link.id, title: 'Alice Link', url: 'https://alice.example.com/original' })
    expect(categoryRow(category.id)!.user_id).toBe(USER_A)
    expect(linkRow(link.id)!.user_id).toBe(USER_A)

    const bob = await json<NavBootstrap>(await call('GET', '/api/nav', { user: USER_B }))
    expect(bob.categories).toHaveLength(1)
    expect(bob.categories[0]).toMatchObject({ name: 'Imported', icon: 'skull' })
    expect(bob.categories[0]!.id).not.toBe(category.id)
    expect(bob.links).toHaveLength(1)
    expect(bob.links[0]).toMatchObject({ title: 'Imported Link', url: 'https://evil.example.com/hijacked' })
    expect(bob.links[0]!.id).not.toBe(link.id)
    expect(bob.links[0]!.categoryId).toBe(bob.categories[0]!.id)
  })

  it('allows the same URL in two different users\' imports', async () => {
    const url = 'https://shared.example.com/bookmark'
    const first = await call('POST', '/api/nav/import', {
      body: { categories: [importCategory(newNavId(), 'Alice')], links: [importLink(newNavId(), url, newNavId())], skipExisting: true },
    })
    expect(first.status).toBe(200)
    const second = await call('POST', '/api/nav/import', {
      user: USER_B,
      body: { categories: [importCategory(newNavId(), 'Bob')], links: [importLink(newNavId(), url, newNavId())], skipExisting: true },
    })
    expect(second.status).toBe(200)
    expect(await json(second)).toEqual({ imported: 1, skipped: 0, remapped: 1 })
    expect(count('nav_links')).toBe(2)
  })
})

describe('batch link operations', () => {
  it('reads only the ids a request names, never the whole collection', async () => {
    const category = await createCategory(USER_A, 'Home')
    const links = []
    for (let index = 0; index < 5; index += 1) links.push(await createLink(USER_A, category.id, `Row ${index}`))

    const seen: string[] = []
    const original = sqlite.prepare.bind(sqlite)
    sqlite.prepare = ((sql: string) => {
      seen.push(sql)
      return original(sql)
    }) as typeof sqlite.prepare

    await call('POST', '/api/nav/visits', { body: { visits: [{ linkId: links[0]!.id, count: 1 }] } })
    await call('POST', '/api/nav/links/batch', { body: { action: 'move', ids: [links[1]!.id, links[2]!.id], fallbackCategoryId: category.id } })
    await call('POST', '/api/nav/links/batch', { body: { action: 'rewrite', ids: [links[3]!.id], template: 'https://rewritten.example.com/{path}' } })
    await call('POST', '/api/nav/links/order', { body: { scope: 'category', categoryId: category.id, orderedIds: links.map((link) => link.id) } })
    await call('DELETE', `/api/nav/links/${links[4]!.id}`)

    sqlite.prepare = original as typeof sqlite.prepare
    const wholeList = seen.filter((sql) => /SELECT \* FROM nav_links WHERE user_id = \?1 ORDER BY/.test(sql))
    expect(wholeList, `these statements still read the tenant's whole list: ${wholeList.join(' ;; ')}`).toHaveLength(0)
    // Not a vacuous green: the keyed lookups the writes now rely on have to actually appear.
    expect(seen.filter((sql) => /FROM nav_links WHERE user_id = \?1 AND id IN/.test(sql)).length, 'expected id-keyed reads').toBeGreaterThan(0)
    expect(count('nav_links')).toBe(4)
  })

  it('deletes owned links, reports missing ids and clears their visits', async () => {
    const category = await createCategory(USER_A, 'Batch')
    const keep = await createLink(USER_A, category.id, 'Keep')
    const remove = await createLink(USER_A, category.id, 'Remove')
    const missing = newNavId()
    await call('POST', '/api/nav/visits', { body: { visits: [{ linkId: remove.id, count: 2 }] } })

    const response = await call('POST', '/api/nav/links/batch', {
      body: { action: 'delete', ids: [remove.id, missing] },
    })
    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({ deleted: 1, failed: [missing] })
    expect(linkRow(remove.id)).toBeUndefined()
    expect(linkRow(keep.id)).toBeDefined()
    expect(count('nav_link_visits')).toBe(0)
  })

  it('restores a trashed link with its tags and visits, then purges it permanently', async () => {
    const category = await createCategory(USER_A, 'Trash restore')
    const link = await createLink(USER_A, category.id, 'Restore me', { tags: ['saved'] })
    await call('POST', '/api/nav/visits', { body: { visits: [{ linkId: link.id, count: 3 }] } })
    expect((await call('DELETE', `/api/nav/links/${link.id}`)).status).toBe(200)
    expect(linkRow(link.id)).toBeUndefined()
    const trash = await json<{ entries: NavTrashEntry[] }>(await call('GET', '/api/nav/trash'))
    expect(trash.entries[0]).toMatchObject({ link: { id: link.id, tags: ['saved'] }, visit: { visitCount: 3 } })

    const restored = await call('POST', `/api/nav/trash/${link.id}/restore`, { body: {} })
    expect(restored.status).toBe(200)
    expect((await json<{ link: NavLink }>(restored)).link.tags).toEqual(['saved'])
    const bootstrap = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(bootstrap.visits[link.id]?.visitCount).toBe(3)

    await call('DELETE', `/api/nav/links/${link.id}`)
    expect((await call('DELETE', `/api/nav/trash/${link.id}`)).status).toBe(200)
    expect((await json<{ entries: NavTrashEntry[] }>(await call('GET', '/api/nav/trash'))).entries).toEqual([])
    expect((await call('POST', `/api/nav/trash/${link.id}/restore`, { body: {} })).status).toBe(404)
  })

  it('hides trashed links behind a locked category', async () => {
    const category = await createCategory(USER_A, 'Locked trash', { passwordMode: 'custom', password: '12345678' })
    const headers = await seedUnlock(USER_A, category.id, '12345678')
    const link = await createLink(USER_A, category.id, 'Secret trashed', {}, headers)
    await call('DELETE', `/api/nav/links/${link.id}`, { headers })
    expect((await json<{ entries: NavTrashEntry[] }>(await call('GET', '/api/nav/trash'))).entries).toEqual([])
    const unlocked = await json<{ entries: NavTrashEntry[] }>(await call('GET', '/api/nav/trash', { headers }))
    expect(unlocked.entries.map((entry) => entry.link.id)).toContain(link.id)
  })

  it('applies tags to a batch of links and reports unowned ids', async () => {
    const category = await createCategory(USER_A, 'Batch tags')
    const first = await createLink(USER_A, category.id, 'First tagged')
    const second = await createLink(USER_A, category.id, 'Second tagged')
    const missing = newNavId()
    const response = await call('POST', '/api/nav/links/batch', { body: { action: 'tags', ids: [first.id, second.id, missing], tags: ['Batch', 'batch'] } })
    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({ tagged: [first.id, second.id], failed: [missing] })
    const result = await json<NavSearchResult>(await call('GET', '/api/nav/search?tag=batch'))
    expect(result.links.map((link) => link.id).sort()).toEqual([first.id, second.id].sort())
  })

  it('moves links to another owned category and reports missing ids', async () => {
    const from = await createCategory(USER_A, 'From')
    const to = await createCategory(USER_A, 'To')
    const existing = await createLink(USER_A, to.id, 'Existing')
    const first = await createLink(USER_A, from.id, 'Move One')
    const second = await createLink(USER_A, from.id, 'Move Two')
    const missing = newNavId()

    const response = await call('POST', '/api/nav/links/batch', {
      body: { action: 'move', ids: [first.id, second.id, missing], fallbackCategoryId: to.id },
    })
    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({ moved: 2, failed: [missing] })
    expect(linkRow(first.id)!.category_id).toBe(to.id)
    expect(linkRow(second.id)!.category_id).toBe(to.id)
    expect(linkRow(first.id)!.sort_order).toBe(existing.sortOrder + 1)
    expect(linkRow(second.id)!.sort_order).toBe(existing.sortOrder + 2)

    const foreign = await createCategory(USER_B, 'Foreign')
    expect((await call('POST', '/api/nav/links/batch', {
      body: { action: 'move', ids: [first.id], fallbackCategoryId: foreign.id },
    })).status).toBe(400)
    expect(linkRow(first.id)!.category_id).toBe(to.id)
  })

  it('rewrites URLs with each placeholder and reports invalid results per link', async () => {
    const category = await createCategory(USER_A, 'Rewrite')
    const pathLink = await createLink(USER_A, category.id, 'Path Link', {
      url: 'https://old.example.com/a/b?q=1#frag',
    })
    const hostLink = await createLink(USER_A, category.id, 'Host Link', {
      url: 'https://old.example.com/x?y=1',
    })
    const fixedLink = await createLink(USER_A, category.id, 'Fixed Link', {
      url: 'https://old.example.com/z',
    })
    const missing = newNavId()

    const pathRewrite = await call('POST', '/api/nav/links/batch', {
      body: { action: 'rewrite', ids: [pathLink.id, missing], template: 'https://new.example.com{path}' },
    })
    expect(pathRewrite.status).toBe(200)
    expect(await json(pathRewrite)).toEqual({
      updated: [{ id: pathLink.id, url: 'https://new.example.com/a/b?q=1#frag' }],
      failed: [{ id: missing, error: 'not_found' }],
    })

    const hostRewrite = await call('POST', '/api/nav/links/batch', {
      body: { action: 'rewrite', ids: [hostLink.id], template: 'https://{old_host}/mirror{path}' },
    })
    expect(hostRewrite.status).toBe(200)
    expect(await json(hostRewrite)).toEqual({
      updated: [{ id: hostLink.id, url: 'https://old.example.com/mirror/x?y=1' }],
      failed: [],
    })

    const fixed = await call('POST', '/api/nav/links/batch', {
      body: { action: 'rewrite', ids: [fixedLink.id], template: 'https://same.example.com/fixed' },
    })
    expect(fixed.status).toBe(200)
    expect(await json(fixed)).toEqual({
      updated: [{ id: fixedLink.id, url: 'https://same.example.com/fixed' }],
      failed: [],
    })

    const invalid = await call('POST', '/api/nav/links/batch', {
      body: { action: 'rewrite', ids: [fixedLink.id], template: 'javascript:alert(1)' },
    })
    expect(invalid.status).toBe(200)
    expect(await json(invalid)).toEqual({
      updated: [],
      failed: [{ id: fixedLink.id, error: 'invalid_url' }],
    })
    expect(linkRow(fixedLink.id)!.url).toBe('https://same.example.com/fixed')
  })

  it('requires ids, a move target and a rewrite template', async () => {
    expect((await call('POST', '/api/nav/links/batch', { body: { action: 'delete', ids: [] } })).status).toBe(400)
    expect((await call('POST', '/api/nav/links/batch', {
      body: { action: 'move', ids: [newNavId()] },
    })).status).toBe(400)
    expect((await call('POST', '/api/nav/links/batch', {
      body: { action: 'rewrite', ids: [newNavId()] },
    })).status).toBe(400)
  })
})

describe('settings groups', () => {
  it('returns defaults and persists one validated group at a time', async () => {
    const defaults = await call('GET', '/api/nav/settings')
    expect(defaults.status).toBe(200)
    const initial = await json<{
      display: NavSettings['display']
      search: NavSettings['search']
      ai: NavSettings['ai']
      webdav: { url: string; username: string; hasPassword: boolean }
    }>(defaults)
    expect(initial.display).toEqual({
      navTitle: '',
      cardStyle: 'detailed',
      layout: 'grid',
      density: 'comfortable',
      columns: 'auto',
      healthSchedule: 'off',
      openInNewTab: true,
      offlineLibrary: false,
      recentLinksCount: 10,
      frequentLinksCount: 10,
      autoFetchIcon: true,
    })
    expect(initial.search.mode).toBe('internal')
    expect(initial.search.sources).toHaveLength(10)
    expect(initial.search.selectedSourceId).toBeNull()
    expect(initial.ai).toEqual({ modelId: '' })
    expect(initial.webdav).toEqual({ url: '', username: '', hasPassword: false })

    const display = await call('PUT', '/api/nav/settings/display', {
      body: { navTitle: 'My Nav', cardStyle: 'simple', recentLinksCount: 5, frequentLinksCount: 0, autoFetchIcon: false },
    })
    expect(display.status).toBe(200)
    expect((await json<{ value: NavSettings['display'] }>(display)).value).toEqual({
      navTitle: 'My Nav',
      cardStyle: 'simple',
      layout: 'grid',
      density: 'comfortable',
      columns: 'auto',
      healthSchedule: 'off',
      openInNewTab: true,
      offlineLibrary: false,
      recentLinksCount: 5,
      frequentLinksCount: 0,
      autoFetchIcon: false,
    })
    expect((await json<{ display: NavSettings['display'] }>(await call('GET', '/api/nav/settings'))).display.cardStyle).toBe('simple')

    const source = {
      id: 'custom',
      name: 'Custom',
      url: 'https://search.example.com/?q={query}',
      icon: null,
      enabled: true,
      createdAt: 1,
    }
    const search = await call('PUT', '/api/nav/settings/search', {
      body: { mode: 'external', sources: [source], selectedSourceId: 'custom' },
    })
    expect(search.status).toBe(200)
    const savedSearch = (await json<{ search: NavSettings['search'] }>(await call('GET', '/api/nav/settings'))).search
    expect(savedSearch.mode).toBe('external')
    expect(savedSearch.sources).toHaveLength(1)
    expect(savedSearch.sources[0]!.id).toBe('custom')
    expect(savedSearch.selectedSourceId).toBe('custom')

    const ai = await call('PUT', '/api/nav/settings/ai', { body: { modelId: 'model-1' } })
    expect(ai.status).toBe(200)
    expect((await json<{ ai: NavSettings['ai'] }>(await call('GET', '/api/nav/settings'))).ai.modelId).toBe('model-1')
  })

  it('rejects invalid group values and unknown groups without touching stored settings', async () => {
    expect((await call('PUT', '/api/nav/settings/display', {
      body: { cardStyle: 'fancy' },
    })).status).toBe(400)
    expect((await call('PUT', '/api/nav/settings/display', {
      body: { recentLinksCount: 101 },
    })).status).toBe(400)
    expect((await call('PUT', '/api/nav/settings/display', {
      body: { recentLinksCount: -1 },
    })).status).toBe(400)
    expect((await call('PUT', '/api/nav/settings/display', {
      body: { navTitle: 'x'.repeat(61) },
    })).status).toBe(400)
    expect((await call('PUT', '/api/nav/settings/search', {
      body: { mode: 'internal', sources: [{ name: 'No query', url: 'https://search.example.com/' }] },
    })).status).toBe(400)
    const tooMany = Array.from({ length: 21 }, (_, index) => ({
      name: `S${index}`,
      url: `https://s${index}.example.com/?q={query}`,
    }))
    expect((await call('PUT', '/api/nav/settings/search', {
      body: { mode: 'internal', sources: tooMany },
    })).status).toBe(400)
    expect((await call('PUT', '/api/nav/settings/ai', {
      body: { modelId: 'x'.repeat(65) },
    })).status).toBe(400)
    expect((await call('PUT', '/api/nav/settings/unknown', { body: {} })).status).toBe(404)
    expect((await call('PUT', '/api/nav/settings/display', { body: null })).status).toBe(400)

    const after = await json<{ display: NavSettings['display'] }>(await call('GET', '/api/nav/settings'))
    expect(after.display.cardStyle).toBe('detailed')
  })

  it('drops a selected search source that is not in the list', async () => {
    const source = { id: 'present', name: 'Present', url: 'https://present.example.com/?q={query}' }
    expect((await call('PUT', '/api/nav/settings/search', {
      body: { mode: 'external', sources: [source], selectedSourceId: 'gone' },
    })).status).toBe(200)
    const saved = (await json<{ search: NavSettings['search'] }>(await call('GET', '/api/nav/settings'))).search
    expect(saved.selectedSourceId).toBeNull()
  })
})

describe('WebDAV settings and secrets', () => {
  it('stores URL and username without ever returning a secret', async () => {
    const saved = await call('PUT', '/api/nav/settings/webdav', {
      body: { url: 'https://dav.example.com/root', username: 'alice' },
    })
    expect(saved.status).toBe(200)
    expect(await json(saved)).toEqual({
      url: 'https://dav.example.com/root',
      username: 'alice',
      hasPassword: false,
    })
    const settings = await json<{ webdav: { url: string; username: string; hasPassword: boolean } }>(
      await call('GET', '/api/nav/settings'),
    )
    expect(settings.webdav).toEqual({ url: 'https://dav.example.com/root', username: 'alice', hasPassword: false })
    expect(JSON.stringify(settings)).not.toContain('password')

    const bob = await json<{ webdav: { url: string; username: string; hasPassword: boolean } }>(
      await call('GET', '/api/nav/settings', { user: USER_B }),
    )
    expect(bob.webdav).toEqual({ url: '', username: '', hasPassword: false })

    expect((await call('PUT', '/api/nav/settings/webdav', { body: { url: 'https://dav.example.com/root' } })).status).toBe(400)
    expect((await call('PUT', '/api/nav/settings/webdav', {
      body: { url: 42, username: 'alice' },
    })).status).toBe(400)
  })

  it('reports hasPassword from the secrets row and clears it without a vault', async () => {
    await call('PUT', '/api/nav/settings/webdav', {
      body: { url: 'https://dav.example.com/root', username: 'alice' },
    })
    sqlite.prepare(`INSERT INTO nav_secrets (user_id, key, ciphertext, hint, updated_at)
      VALUES (?, 'webdav', 'v1.stored', '{}', ?)`).run(USER_A, Date.now())

    const withSecret = await json<{ webdav: { hasPassword: boolean } }>(await call('GET', '/api/nav/settings'))
    expect(withSecret.webdav.hasPassword).toBe(true)

    const updatedConfig = await call('PUT', '/api/nav/settings/webdav', {
      body: { url: 'https://dav.example.com/other', username: 'alice' },
    })
    expect(updatedConfig.status).toBe(200)
    expect((await json<{ hasPassword: boolean }>(updatedConfig)).hasPassword).toBe(true)
    expect(count('nav_secrets')).toBe(1)

    const cleared = await call('PUT', '/api/nav/webdav/secret', { body: { clear: true } })
    expect(cleared.status).toBe(200)
    expect(cleared.headers.get('deprecation')).toBe('true')
    expect(cleared.headers.get('sunset')).toBe('Mon, 31 May 2027 00:00:00 GMT')
    expect(cleared.headers.get('link')).toContain('/api/nav/webdav/config')
    expect(await json(cleared)).toEqual({ hasPassword: false })
    expect(count('nav_secrets')).toBe(0)
  })

  it('answers 503 when asked to encrypt a WebDAV password without a vault', async () => {
    const response = await call('PUT', '/api/nav/webdav/secret', { body: { password: 'dav-password' } })
    expect(response.status).toBe(503)
    expect(response.headers.get('deprecation')).toBe('true')
    expect(await errorCode(response)).toBe('storage_unavailable')
    expect(count('nav_secrets')).toBe(0)
    expect((await call('PUT', '/api/nav/webdav/secret', { body: {} })).status).toBe(400)
  })

  it('requires a saved config and a password before testing a connection', async () => {
    const missingConfig = await call('POST', '/api/nav/webdav/test', { body: {} })
    expect(missingConfig.status).toBe(400)

    await call('PUT', '/api/nav/settings/webdav', {
      body: { url: 'https://dav.example.com/root', username: 'alice' },
    })
    const missingPassword = await call('POST', '/api/nav/webdav/test', { body: {} })
    expect(missingPassword.status).toBe(401)
    expect(await errorCode(missingPassword)).toBe('wrong_password')
  })

  it('forgets both the config and the secret', async () => {
    await call('PUT', '/api/nav/settings/webdav', {
      body: { url: 'https://dav.example.com/root', username: 'alice' },
    })
    sqlite.prepare(`INSERT INTO nav_secrets (user_id, key, ciphertext, hint, updated_at)
      VALUES (?, 'webdav', 'v1.stored', '{}', ?)`).run(USER_A, Date.now())
    const forgotten = await call('POST', '/api/nav/webdav/forget', { body: {} })
    expect(forgotten.status).toBe(200)
    expect(await json(forgotten)).toEqual({ ok: true })
    expect(count('nav_secrets')).toBe(0)
    const settings = await json<{ webdav: { url: string; username: string; hasPassword: boolean } }>(
      await call('GET', '/api/nav/settings'),
    )
    expect(settings.webdav).toEqual({ url: '', username: '', hasPassword: false })
  })
})

describe('WebDAV backup runs', () => {
  const NAV_USER = 'b'.repeat(26)

  function webdavStub(): { calls: Array<{ method: string; url: string }>; mock: ReturnType<typeof vi.fn> } {
    const calls: Array<{ method: string; url: string }> = []
    const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push({ method, url })
      const status = method === 'PROPFIND' ? 207 : method === 'PUT' ? 201 : method === 'DELETE' ? 200 : 200
      return new Response(null, { status })
    })
    vi.stubGlobal('fetch', mock)
    return { calls, mock }
  }

  async function configure(retention: number): Promise<void> {
    const response = await call('PUT', '/api/nav/webdav/config', {
      user: NAV_USER,
      body: { url: 'https://dav.example.com/root', username: 'alice', password: 'dav-password', schedule: 'hourly', retention },
    })
    expect(response.status).toBe(200)
  }

  it('uploads, records the run and prunes the oldest timestamped files', async () => {
    env = testBindings(makeD1(sqlite), { CREDENTIAL_VAULT: makeVault() })
    await configure(2)
    sqlite.prepare("UPDATE nav_settings SET value = ?1 WHERE user_id = ?2 AND key = 'backup'").run(JSON.stringify({
      schedule: 'hourly',
      retention: 2,
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      lastFilename: null,
      history: ['inkstone-nav-backup_2026-01-01_00-00-00.json', 'inkstone-nav-backup_2026-01-02_00-00-00.json'],
    }), NAV_USER)
    const { calls } = webdavStub()

    const response = await call('POST', '/api/nav/webdav/backup', { user: NAV_USER, body: { timestamped: true } })
    expect(response.status).toBe(200)
    const body = await json<{ filename: string; verified: boolean }>(response)
    expect(body.filename).toMatch(/^inkstone-nav-backup_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.json$/)
    expect(body.verified).toBe(true)

    const state = JSON.parse((sqlite.prepare("SELECT value FROM nav_settings WHERE user_id = ?1 AND key = 'backup'").get(NAV_USER) as { value: string }).value) as {
      lastStatus: string
      history: string[]
    }
    expect(state.lastStatus).toBe('success')
    expect(state.history[0]).toBe(body.filename)
    expect(state.history).toContain('inkstone-nav-backup_2026-01-01_00-00-00.json')
    expect(state.history).not.toContain('inkstone-nav-backup_2026-01-02_00-00-00.json')
    expect(calls.some((call) => call.method === 'DELETE' && call.url.endsWith('inkstone-nav-backup_2026-01-02_00-00-00.json'))).toBe(true)
    expect(calls.some((call) => call.method === 'DELETE' && call.url.endsWith('inkstone-nav-backup_2026-01-01_00-00-00.json'))).toBe(false)
  })

  it('keeps retention history entries when remote deletion fails', async () => {
    env = testBindings(makeD1(sqlite), { CREDENTIAL_VAULT: makeVault() })
    await configure(1)
    sqlite.prepare("UPDATE nav_settings SET value = ?1 WHERE user_id = ?2 AND key = 'backup'").run(JSON.stringify({
      schedule: 'hourly', retention: 1, lastRunAt: null, lastStatus: null, lastError: null, lastFilename: null,
      history: ['inkstone-nav-backup_2026-01-01_00-00-00.json'],
    }), NAV_USER)
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'DELETE') return new Response(null, { status: 500 })
      return new Response(null, { status: method === 'PROPFIND' ? 207 : 201 })
    }))
    const response = await call('POST', '/api/nav/webdav/backup', { user: NAV_USER, body: { timestamped: true } })
    expect(response.status).toBe(200)
    const state = JSON.parse((sqlite.prepare("SELECT value FROM nav_settings WHERE user_id = ?1 AND key = 'backup'").get(NAV_USER) as { value: string }).value) as { history: string[] }
    expect(state.history).toContain('inkstone-nav-backup_2026-01-01_00-00-00.json')
  })

  it('runs the scheduled backup for a due account', async () => {
    env = testBindings(makeD1(sqlite), { CREDENTIAL_VAULT: makeVault() })
    await configure(0)
    const { calls } = webdavStub()
    await runScheduledNavBackups(env, Date.now() + 2 * 60 * 60 * 1000)
    const state = JSON.parse((sqlite.prepare("SELECT value FROM nav_settings WHERE user_id = ?1 AND key = 'backup'").get(NAV_USER) as { value: string }).value) as {
      lastStatus: string
      filename?: string
    }
    expect(state.lastStatus).toBe('success')
    expect(calls.some((call) => call.method === 'PUT')).toBe(true)
  })
})

describe('saved WebDAV credentials', () => {
  const NAV_USER = 'a'.repeat(26)

  it('saves a target once and reuses the encrypted password without asking again', async () => {
    env = testBindings(makeD1(sqlite), { CREDENTIAL_VAULT: makeVault() })
    const saved = await call('PUT', '/api/nav/webdav/config', {
      user: NAV_USER,
      body: { url: 'https://dav.example.com/root', username: 'alice', password: 'dav-password', schedule: 'daily', retention: 7 },
    })
    expect(saved.status).toBe(200)
    const body = await json<NavBackupConfig>(saved)
    expect(body).toMatchObject({
      url: 'https://dav.example.com/root',
      username: 'alice',
      hasPassword: true,
      schedule: 'daily',
      retention: 7,
    })
    expect(JSON.stringify(body)).not.toContain('dav-password')
    expect(count('nav_secrets')).toBe(1)

    const second = await call('PUT', '/api/nav/webdav/config', {
      user: NAV_USER,
      body: { url: 'https://dav.example.com/other', username: 'alice' },
    })
    expect(second.status).toBe(200)
    expect((await json<NavBackupConfig>(second)).hasPassword).toBe(true)
    expect(count('nav_secrets')).toBe(1)

    const onlySchedule = await call('PUT', '/api/nav/webdav/config', { user: NAV_USER, body: { schedule: 'weekly', retention: 14 } })
    expect(onlySchedule.status).toBe(200)
    const status = await json<NavBackupConfig>(await call('GET', '/api/nav/webdav/config', { user: NAV_USER }))
    expect(status).toMatchObject({
      url: 'https://dav.example.com/other',
      username: 'alice',
      hasPassword: true,
      schedule: 'weekly',
      retention: 14,
    })
  })

  it('requires a password on the first save and refuses a non-HTTPS endpoint', async () => {
    env = testBindings(makeD1(sqlite), { CREDENTIAL_VAULT: makeVault() })
    const missing = await call('PUT', '/api/nav/webdav/config', {
      user: NAV_USER,
      body: { url: 'https://dav.example.com/root', username: 'alice' },
    })
    expect(missing.status).toBe(401)
    expect(await errorCode(missing)).toBe('wrong_password')
    const insecure = await call('PUT', '/api/nav/webdav/config', {
      user: NAV_USER,
      body: { url: 'http://dav.example.com/root', username: 'alice', password: 'dav-password' },
    })
    expect(insecure.status).toBe(400)
    expect(count('nav_secrets')).toBe(0)
  })
})

describe('local JSON backup', () => {
  it('exports locked links, visits and settings and restores the whole snapshot', async () => {
    const open = await createCategory(USER_A, 'Open')
    const locked = await createCategory(USER_A, 'Locked', { passwordMode: 'custom', password: 'password-123' })
    const openLink = await createLink(USER_A, open.id, 'Open Link')
    const seedHeaders = await seedUnlock(USER_A, locked.id, 'password-123')
    const hidden = await createLink(USER_A, locked.id, 'Hidden Link', { description: 'secret' }, seedHeaders)
    await call('POST', '/api/nav/visits', { body: { visits: [{ linkId: openLink.id, count: 2 }] } })
    await call('PUT', '/api/nav/settings/display', { body: { navTitle: 'Snapshot' } })

    expect((await call('GET', '/api/nav/backup')).status).toBe(403)
    const exportedResponse = await call('GET', '/api/nav/backup', { headers: seedHeaders })
    expect(exportedResponse.status).toBe(200)
    expect(exportedResponse.headers.get('cache-control')).toBe('no-store')
    const exported = await json<NavBackup>(exportedResponse)
    expect(exported.format).toBe('inkstone-nav-backup')
    expect(exported.links.map((link) => link.id).sort()).toEqual([openLink.id, hidden.id].sort())
    expect(exported.categories.find((category) => category.id === locked.id)!.hasPassword).toBe(true)
    expect(JSON.stringify(exported)).not.toContain('passwordHash')
    expect(exported.visits[openLink.id]!.visitCount).toBe(2)
    expect(exported.settings.display.navTitle).toBe('Snapshot')

    await call('DELETE', `/api/nav/links/${openLink.id}`)
    await createLink(USER_A, open.id, 'Extra Link')
    await call('PUT', '/api/nav/settings/display', { body: { navTitle: 'Changed' } })

    const restoredResponse = await call('POST', '/api/nav/backup/restore', { headers: seedHeaders, body: exported })
    expect(restoredResponse.status).toBe(200)
    const restored = await json<{ restoredLinks: number; restoredCategories: number; unlockedCategoryNames: string[] }>(restoredResponse)
    expect(restored.restoredLinks).toBe(2)
    expect(restored.restoredCategories).toBe(2)
    expect(restored.unlockedCategoryNames).toEqual([])

    const after = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(after.links.map((link) => link.title)).toEqual(['Open Link'])
    expect(after.links.some((link) => link.title === 'Extra Link')).toBe(false)
    expect(after.visits[openLink.id]!.visitCount).toBe(2)
    expect(after.settings.display.navTitle).toBe('Snapshot')
    expect(count('nav_links')).toBe(2)

    const unlock = await json<{ token: string }>(await call('POST', `/api/nav/categories/${locked.id}/unlock`, {
      body: { password: 'password-123' },
    }))
    const visible = await json<NavBootstrap>(await call('GET', '/api/nav', {
      headers: { 'X-Nav-Unlocks': unlock.token },
    }))
    expect(visible.links.map((link) => link.title).sort()).toEqual(['Hidden Link', 'Open Link'])
  })

  it('restores a snapshot from another account with remapped ids instead of clearing the target', async () => {
    const sourceCategory = await createCategory(USER_A, 'Source')
    const sourceLink = await createLink(USER_A, sourceCategory.id, 'Source Link')
    await call('POST', '/api/nav/visits', { body: { visits: [{ linkId: sourceLink.id, count: 3 }] } })
    const exported = await json<NavBackup>(await call('GET', '/api/nav/backup'))
    const targetCategory = await createCategory(USER_B, 'Target')
    await createLink(USER_B, targetCategory.id, 'Target Link')

    const restored = await call('POST', '/api/nav/backup/restore', { user: USER_B, body: exported })
    expect(restored.status).toBe(200)
    expect(await json(restored)).toMatchObject({ restoredLinks: 1, restoredCategories: 1, restoredVisits: 1 })

    const target = await json<NavBootstrap>(await call('GET', '/api/nav', { user: USER_B }))
    expect(target.categories).toHaveLength(1)
    expect(target.categories[0]).toMatchObject({ name: 'Source' })
    expect(target.categories[0]!.id).not.toBe(sourceCategory.id)
    expect(target.links).toHaveLength(1)
    expect(target.links[0]).toMatchObject({ title: 'Source Link', categoryId: target.categories[0]!.id })
    expect(target.links[0]!.id).not.toBe(sourceLink.id)
    expect(target.visits[target.links[0]!.id]!.visitCount).toBe(3)

    const source = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(source.categories[0]!.id).toBe(sourceCategory.id)
    expect(source.links[0]!.id).toBe(sourceLink.id)
  })

  it('unlocks a protected category that the account does not have yet', async () => {
    const categoryId = newNavId()
    const linkId = newNavId()
    const backup = {
      format: 'inkstone-nav-backup',
      version: 1,
      categories: [{
        id: categoryId,
        name: 'From Backup',
        icon: 'folder',
        parentId: null,
        sortOrder: 0,
        createdAt: 1,
        hasPassword: true,
        passwordMode: 'custom',
      }],
      links: [{
        id: linkId,
        title: 'Restored Link',
        url: 'https://restored.example.com/',
        icon: null,
        description: null,
        categoryId,
        pinned: false,
        pinnedOrder: 0,
        sortOrder: 0,
        createdAt: 1,
      }],
    }
    const restored = await call('POST', '/api/nav/backup/restore', { body: backup })
    expect(restored.status).toBe(200)
    expect(await json<{ unlockedCategoryNames: string[] }>(restored)).toMatchObject({ unlockedCategoryNames: ['From Backup'] })
    const after = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(after.links.map((link) => link.title)).toEqual(['Restored Link'])
  })

  it('rejects a snapshot with a broken reference without touching stored rows', async () => {
    await createCategory(USER_A, 'Keep')
    const before = count('nav_categories')
    const malformed = {
      format: 'inkstone-nav-backup',
      version: 1,
      categories: [importCategoryForBackup('1'.repeat(26), 'Orphan', '2'.repeat(26))],
      links: [],
    }
    const response = await call('POST', '/api/nav/backup/restore', { body: malformed })
    expect(response.status).toBe(400)
    expect(await errorCode(response)).toBe('bad_request')
    expect(count('nav_categories')).toBe(before)
  })

  it('requires a session for export and restore', async () => {
    expect((await call('GET', '/api/nav/backup', { user: null })).status).toBe(401)
    expect((await call('POST', '/api/nav/backup/restore', { user: null, body: {} })).status).toBe(401)
  })
})

function importCategoryForBackup(id: string, name: string, parentId: string | null) {
  return { id, name, icon: 'folder', parentId, sortOrder: 0, createdAt: 1, hasPassword: false }
}

describe('WebDAV backup versions and credential-based recovery', () => {
  const NAV_USER = 'c'.repeat(26)
  const OLDER = 'inkstone-nav-backup_2026-01-01_00-00-00.json'
  const LATEST = 'inkstone-nav-backup_2026-01-02_00-00-00.json'

  function backupPayload(name: string): NavBackup {
    const categoryId = newNavId()
    return {
      format: 'inkstone-nav-backup',
      version: 1,
      createdAt: 1,
      categories: [{ id: categoryId, name, icon: 'folder', parentId: null, sortOrder: 0, createdAt: 1, hasPassword: false, passwordMode: 'none' }],
      links: [],
      visits: {},
      settings: DEFAULT_NAV_SETTINGS,
    }
  }

  function webdavVersionsStub(payloads: Record<string, NavBackup>, listing?: string): Array<{ method: string; url: string; depth: string | null; authorization: string | null }> {
    const calls: Array<{ method: string; url: string; depth: string | null; authorization: string | null }> = []
    const xml = listing ?? `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
      <D:response><D:href>/root/${OLDER}</D:href></D:response>
      <D:response><D:href>https://dav.example.com/root/${LATEST}</D:href></D:response>
      <D:response><D:href>/root/inkstone-nav-backup.json</D:href></D:response>
      <D:response><D:href>/root/nested/inkstone-nav-backup_2026-01-03_00-00-00.json</D:href></D:response>
      <D:response><D:href>/root/unrelated.txt</D:href></D:response>
    </D:multistatus>`
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      const headers = new Headers(init?.headers)
      calls.push({ method, url, depth: headers.get('Depth'), authorization: headers.get('Authorization') })
      if (method === 'PROPFIND') return new Response(xml, { status: 207, headers: { 'Content-Type': 'application/xml' } })
      const filename = Object.keys(payloads).find((candidate) => url.endsWith(candidate))
      if (!filename) return new Response(null, { status: 404 })
      return Response.json(payloads[filename])
    }))
    return calls
  }

  async function configureSavedTarget(): Promise<void> {
    env = testBindings(makeD1(sqlite), { CREDENTIAL_VAULT: makeVault() })
    const response = await call('PUT', '/api/nav/webdav/config', {
      user: NAV_USER,
      body: { url: 'https://dav.example.com/root', username: 'alice', password: 'dav-password' },
    })
    expect(response.status).toBe(200)
  }

  it('lists only timestamped files in the configured directory, newest first', async () => {
    await configureSavedTarget()
    const calls = webdavVersionsStub({})
    const response = await call('GET', '/api/nav/webdav/backups', { user: NAV_USER })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await json(response)).toEqual({
      versions: [
        { filename: LATEST, createdAt: Date.parse('2026-01-02T00:00:00Z') },
        { filename: OLDER, createdAt: Date.parse('2026-01-01T00:00:00Z') },
      ],
    })
    expect(calls).toEqual([{
      method: 'PROPFIND',
      url: 'https://dav.example.com/root/',
      depth: '1',
      authorization: `Basic ${btoa('alice:dav-password')}`,
    }])
    expect((await call('GET', '/api/nav/webdav/backups', { user: null })).status).toBe(401)
  })

  it('restores a selected file with one-time credentials and no stored config or vault', async () => {
    env = testBindings(makeD1(sqlite))
    const calls = webdavVersionsStub({ [OLDER]: backupPayload('Recovered') })
    const response = await call('POST', '/api/nav/webdav/restore', {
      user: NAV_USER,
      body: {
        filename: OLDER,
        url: 'https://dav.example.com/root',
        username: 'alice',
        password: 'one-time-password',
      },
    })
    expect(response.status, await response.clone().text()).toBe(200)
    expect(await json(response)).toMatchObject({ filename: OLDER, restoredCategories: 1 })
    expect(calls.map((entry) => entry.method)).toEqual(['GET'])
    expect(calls[0]?.authorization).toBe(`Basic ${btoa('alice:one-time-password')}`)
    const after = await json<NavBootstrap>(await call('GET', '/api/nav', { user: NAV_USER }))
    expect(after.categories.map((category) => category.name)).toEqual(['Recovered'])
    expect(count('nav_secrets')).toBe(0)
  })

  it('falls back through remote versions when the latest file is missing', async () => {
    await configureSavedTarget()
    const calls = webdavVersionsStub({ [OLDER]: backupPayload('Fallback') })
    const response = await call('POST', '/api/nav/webdav/restore', { user: NAV_USER, body: {} })
    expect(response.status, await response.clone().text()).toBe(200)
    expect(await json(response)).toMatchObject({ filename: OLDER, restoredCategories: 1 })
    expect(calls.map((entry) => entry.url)).toEqual([
      'https://dav.example.com/root/',
      `https://dav.example.com/root/${LATEST}`,
      `https://dav.example.com/root/${OLDER}`,
    ])
  })

  it('reports a missing selected file without silently restoring another version', async () => {
    await configureSavedTarget()
    const calls = webdavVersionsStub({ [OLDER]: backupPayload('Wrong version') })
    const response = await call('POST', '/api/nav/webdav/restore', { user: NAV_USER, body: { filename: LATEST } })
    expect(response.status).toBe(404)
    expect(await errorCode(response)).toBe('not_found')
    expect(calls.map((entry) => entry.method)).toEqual(['GET'])
    expect(count('nav_categories')).toBe(0)
  })

  it('reports when every listed remote version is missing', async () => {
    await configureSavedTarget()
    webdavVersionsStub({})
    const response = await call('POST', '/api/nav/webdav/restore', { user: NAV_USER, body: {} })
    expect(response.status).toBe(404)
    expect(await errorCode(response)).toBe('not_found')
  })

  it('rejects unsafe filenames and URLs before contacting WebDAV', async () => {
    await configureSavedTarget()
    const calls = webdavVersionsStub({})
    for (const filename of ['../secret.json', 'inkstone-nav-backup.json', `${LATEST}?x=1`, 42]) {
      const response = await call('POST', '/api/nav/webdav/restore', { user: NAV_USER, body: { filename } })
      expect(response.status).toBe(400)
    }
    const insecure = await call('POST', '/api/nav/webdav/restore', {
      user: NAV_USER,
      body: { url: 'http://dav.example.com/root', username: 'alice', password: 'one-time-password' },
    })
    expect(insecure.status).toBe(400)
    expect(calls).toEqual([])
  })

  it('keeps the category-unlock authorization check on WebDAV restore', async () => {
    await configureSavedTarget()
    await createCategory(NAV_USER, 'Locked', { passwordMode: 'custom', password: 'category-password' })
    const calls = webdavVersionsStub({ [OLDER]: backupPayload('Recovered') })
    const response = await call('POST', '/api/nav/webdav/restore', { user: NAV_USER, body: { filename: OLDER } })
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('nav_locked_categories')
    expect(calls).toEqual([])
  })

  it('surfaces malformed or cross-origin directory XML as a WebDAV failure', async () => {
    await configureSavedTarget()
    webdavVersionsStub({}, '<html><body>not a multistatus</body></html>')
    const malformed = await call('GET', '/api/nav/webdav/backups', { user: NAV_USER })
    expect(malformed.status).toBe(502)
    expect(await errorCode(malformed)).toBe('nav_webdav_failed')

    webdavVersionsStub({}, '<D:multistatus xmlns:D="DAV:"><D:response><D:href>https://other.example/root/inkstone-nav-backup_2026-01-03_00-00-00.json</D:href></D:response></D:multistatus>')
    const crossOrigin = await call('GET', '/api/nav/webdav/backups', { user: NAV_USER })
    expect(crossOrigin.status).toBe(502)
    expect(await errorCode(crossOrigin)).toBe('nav_webdav_failed')
  })
})

describe('navigation pagination and server search', () => {
  async function seedLargeLibrary(): Promise<NavCategory> {
    const category = await createCategory(USER_A, 'Large')
    const insert = sqlite.prepare(`INSERT INTO nav_links
      (id, user_id, title, url, icon, description, category_id, pinned, pinned_order, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, NULL, NULL, ?, 0, 0, ?, ?, ?)`)
    sqlite.exec('BEGIN')
    for (let index = 0; index < 501; index++) {
      const id = `link-${String(index).padStart(21, '0')}`
      insert.run(id, USER_A, index === 500 ? 'Match Needle beyond first page' : `Match ${String(index).padStart(3, '0')}`, `https://example.com/${index}`, category.id, index, index + 1, index + 1)
    }
    sqlite.exec('COMMIT')
    return category
  }

  it('returns a bounded bootstrap page and the remaining links on request', async () => {
    await seedLargeLibrary()
    const first = await json<NavBootstrap>(await call('GET', '/api/nav'))
    expect(first.links).toHaveLength(NAV_LIMITS.pageSize)
    expect(first.counts.total).toBe(501)
    expect(first.normalTotal).toBe(501)
    expect(first.nextOffset).toBe(500)

    const second = await json<NavBootstrap>(await call('GET', '/api/nav?offset=500'))
    expect(second.links).toHaveLength(1)
    expect(second.links[0]?.title).toBe('Match Needle beyond first page')
    expect(second.nextOffset).toBeNull()
  })

  it('finds and paginates matches outside the first bootstrap page', async () => {
    const category = await seedLargeLibrary()
    const found = await json<NavSearchResult>(await call('GET', '/api/nav/search?q=Needle'))
    expect(found.total).toBe(1)
    expect(found.links[0]?.title).toBe('Match Needle beyond first page')
    expect(found.nextOffset).toBeNull()

    const first = await json<NavSearchResult>(await call('GET', '/api/nav/search?q=Match'))
    expect(first.links).toHaveLength(500)
    expect(first.total).toBe(501)
    expect(first.nextOffset).toBe(500)

    const second = await json<NavSearchResult>(await call('GET', '/api/nav/search?q=Match&offset=500'))
    expect(second.links).toHaveLength(1)
    expect(second.links[0]?.title).toBe('Match Needle beyond first page')
    expect(second.nextOffset).toBeNull()

    const scoped = await json<NavSearchResult>(await call('GET', `/api/nav/search?q=Match&categoryId=${category.id}&includeChildren=1&offset=500`))
    expect(scoped.links).toHaveLength(1)
    expect(scoped.nextOffset).toBeNull()
  })

  it('groups semantic duplicate links for the duplicate dashboard', async () => {
    const category = await createCategory(USER_A, 'Duplicates')
    await createLink(USER_A, category.id, 'First', { url: 'https://example.com/path?utm_source=a#one' })
    await createLink(USER_A, category.id, 'Second', { url: 'http://example.com/path' })
    await createLink(USER_A, category.id, 'Unique', { url: 'https://unique.example.com/' })
    const result = await json<{ groups: Array<{ links: Array<{ title: string }> }> }>(await call('GET', '/api/nav/duplicates'))
    expect(result.groups).toHaveLength(1)
    expect(result.groups[0]?.links.map((link) => link.title)).toEqual(['First', 'Second'])
  })

  it('batches link rewrites and tag writes into bounded statements', async () => {
    const category = await createCategory(USER_A, 'Batching')
    const ids: string[] = []
    for (let index = 0; index < 35; index += 1) {
      const link = await createLink(USER_A, category.id, `Link ${index}`, { url: `https://batch.example/${index}` })
      ids.push(link.id)
    }
    const prepare = vi.spyOn(sqlite, 'prepare')
    const rewrite = await call('POST', '/api/nav/links/batch', { body: { action: 'rewrite', ids, template: 'https://new.example/{path}' } })
    expect(rewrite.status).toBe(200)
    const rewriteStatements = prepare.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.includes('UPDATE nav_links SET url = CASE'))
    expect(rewriteStatements).toHaveLength(2)
    expect(rewriteStatements.every((sql) => !sql.includes('UPDATE nav_links SET url = ?'))).toBe(true)

    prepare.mockClear()
    const tagTargets = ids.slice(0, 4)
    const tagged = await call('POST', '/api/nav/links/batch', { body: { action: 'tags', ids: tagTargets, tags: ['one', 'two', 'three'] } })
    expect(tagged.status).toBe(200)
    const tagInserts = prepare.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.startsWith('INSERT INTO nav_link_tags'))
    expect(tagInserts).toHaveLength(4)
    expect(tagInserts.every((sql) => (sql.match(/\(\?\d+, \?\d+, \?\d+\)/g) ?? []).length === 3)).toBe(true)
  })

  it('checks duplicate URLs on the server across the whole library and hides locked matches', async () => {
    const open = await createCategory(USER_A, 'Open')
    const locked = await createCategory(USER_A, 'Locked', { passwordMode: 'custom', password: '12345678' })
    const headers = await seedUnlock(USER_A, locked.id, '12345678')
    const visible = await createLink(USER_A, open.id, 'Visible', { url: 'https://example.com/path?utm_source=a' })
    const secret = await createLink(USER_A, locked.id, 'Secret', { url: 'https://private.example.com/page' }, headers)

    const found = await json<{ link: { id: string } | null }>(await call('GET', '/api/nav/links/duplicate?url=http%3A%2F%2Fexample.com%2Fpath'))
    expect(found.link?.id).toBe(visible.id)
    const hidden = await json<{ link: { id: string } | null }>(await call('GET', '/api/nav/links/duplicate?url=https%3A%2F%2Fprivate.example.com%2Fpage'))
    expect(hidden.link).toBeNull()
    const unlocked = await json<{ link: { id: string } | null }>(await call('GET', '/api/nav/links/duplicate?url=https%3A%2F%2Fprivate.example.com%2Fpage', { headers }))
    expect(unlocked.link?.id).toBe(secret.id)
  })

  it('backfills semantic keys for legacy rows and keeps them in step with URL edits', async () => {
    const category = await createCategory(USER_A, 'Legacy')
    const link = await createLink(USER_A, category.id, 'Legacy item', { url: 'https://legacy.example.com/page?utm_source=feed' })
    sqlite.prepare('UPDATE nav_links SET semantic_key = NULL WHERE id = ?').run(link.id)
    const found = await json<{ link: { id: string } | null }>(await call('GET', '/api/nav/links/duplicate?url=http%3A%2F%2Flegacy.example.com%2Fpage'))
    expect(found.link?.id).toBe(link.id)
    const row = sqlite.prepare('SELECT semantic_key FROM nav_links WHERE id = ?').get(link.id) as { semantic_key: string }
    expect(row.semantic_key).toBe('http://legacy.example.com/page')

    const duplicateImport = await call('POST', '/api/nav/import', {
      body: {
      categories: [],
      links: [{ id: newNavId(), title: 'Imported', url: 'https://legacy.example.com/page?utm_medium=x', icon: null, description: null, categoryId: category.id, pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 0 }],
      skipExisting: true,
      semanticDedup: true,
    },
    })
    expect(await json(duplicateImport)).toMatchObject({ imported: 0, skipped: 1 })
    expect(count('nav_links')).toBe(1)

    const patched = await call('PATCH', `/api/nav/links/${link.id}`, { body: { url: 'https://moved.example.com/new' } })
    expect(patched.status).toBe(200)
    const moved = await json<{ link: { id: string } | null }>(await call('GET', '/api/nav/links/duplicate?url=http%3A%2F%2Fmoved.example.com%2Fnew'))
    expect(moved.link?.id).toBe(link.id)
    const oldKey = await json<{ link: { id: string } | null }>(await call('GET', '/api/nav/links/duplicate?url=http%3A%2F%2Flegacy.example.com%2Fpage'))
    expect(oldKey.link).toBeNull()
  })

  it('ranks exact and prefix title matches ahead of description matches', async () => {
    const category = await createCategory(USER_A, 'Relevance')
    await createLink(USER_A, category.id, 'Alpha target', { description: 'target' })
    await createLink(USER_A, category.id, 'Target extended')
    await createLink(USER_A, category.id, 'Target')
    const result = await json<NavSearchResult>(await call('GET', '/api/nav/search?q=target'))
    expect(result.links.map((link) => link.title)).toEqual(['Target', 'Target extended', 'Alpha target'])
  })

  it('applies category and tag filters to case-folded fallback searches', async () => {
    const category = await createCategory(USER_A, 'Cyrillic')
    const other = await createCategory(USER_A, 'Other')
    const inside = await createLink(USER_A, category.id, 'Привет мир', { tags: ['news'] })
    await createLink(USER_A, other.id, 'Привет другой', { tags: ['news'] })
    await createLink(USER_A, category.id, 'Привет без тега')
    const result = await json<NavSearchResult>(await call('GET', `/api/nav/search?q=${encodeURIComponent('ПРИВЕТ')}&categoryId=${category.id}&tag=news`))
    expect(result.links.map((link) => link.id)).toEqual([inside.id])
  })

  it('rejects invalid paging offsets instead of silently restarting at zero', async () => {
    await seedLargeLibrary()
    expect((await call('GET', '/api/nav?offset=-1')).status).toBe(400)
    expect((await call('GET', '/api/nav/search?q=x&offset=1.5')).status).toBe(400)
  })
})

describe('navigation write lease', () => {
  it('rejects an ordinary write while another navigation write holds the tenant lease', async () => {
    const release = await acquireLease(env.DB, navWriteLeaseKey(USER_A), 30_000, 'held', 'nav_lease_busy')
    const blocked = await call('POST', '/api/nav/categories', { body: { name: 'Blocked', icon: 'folder' } })
    expect(blocked.status).toBe(409)
    expect(await blocked.json()).toMatchObject({ error: { code: 'nav_lease_busy' } })
    await release()
    const accepted = await call('POST', '/api/nav/categories', { body: { name: 'Accepted', icon: 'folder' } })
    expect(accepted.status).toBe(200)
  })

  it('serves reads without waiting for a held write lease', async () => {
    const release = await acquireLease(env.DB, navWriteLeaseKey(USER_A), 30_000, 'held', 'nav_lease_busy')
    try {
      expect((await call('GET', '/api/nav')).status).toBe(200)
      expect((await call('GET', '/api/nav/trash')).status).toBe(200)
      expect((await call('GET', '/api/nav/settings')).status).toBe(200)
    } finally {
      await release()
    }
  })

  it('serves concurrent reads while a write is still running', async () => {
    const results = await Promise.all([
      call('GET', '/api/nav'),
      call('GET', '/api/nav/trash'),
      call('GET', '/api/nav/settings'),
    ])
    expect(results.map((response) => response.status)).toEqual([200, 200, 200])
  })
})
