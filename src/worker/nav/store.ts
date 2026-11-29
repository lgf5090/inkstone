      import { ApiError } from '../lib/errors'
import { acquireLease } from '../lib/lease'
import { newId } from '../lib/id'
import {
  normalizeLinkUrl,
  normalizeNavTags,
  semanticUrlKey,
  NAV_LIMITS,
  type NavAiSettings,
  type NavBackup,
  type NavBackupState,
  type NavBootstrap,
  type NavCategory,
  type NavCategoryKind,
  type NavDisplaySettings,
  type NavImportCategory,
  type NavImportLink,
  type NavLink,
  type NavLinkHealth,
  type NavSearchResult,
  type NavSearchSettings,
  type NavTrashEntry,
  type NavVisit,
} from '@shared/nav/model'
import { rowToCategory, type NavCategoryRow } from './access'
import { navWriteLeaseKey } from './lease'
import { parseAiSettings, parseDisplaySettings, parseNavBackupState, parseSearchSettings } from '@shared/nav/validation'
import { categoriesBehindLock, countVisibleLinks, navSearchMatcher, navSearchRank, rowToLink, visibleLinks, type NavLinkRow } from './selectors'
import { archivedLinkIds, archiveSearchMatches } from './archives'

export interface NavCategoryInput {
  id?: string
  name: string
  icon: string
  parentId: string | null
  passwordHash: string | null
  useDefaultPassword: boolean
  sortOrder?: number
  kind?: NavCategoryKind
}

export interface NavLinkInput {
  id?: string
  title: string
  url: string
  icon: string | null
  description: string | null
  categoryId: string
  tags?: string[]
  pinned: boolean
}

export interface NavLinkPatch {
  title?: string
  url?: string
  icon?: string | null
  description?: string | null
  categoryId?: string
  tags?: string[]
  pinned?: boolean
}

/**
 * Statements per `db.batch()` call.
 *
 * D1 bounds how much one batch may carry, and this repo cannot see that bound from its tests: the
 * node:sqlite double happily accepts a batch of any size, so an unbounded `batch()` stays green here and
 * fails in the field. Every write path whose length follows the user's data chunks through this number —
 * including the ones that already look safe at a few dozen bookmarks.
 */
const MAX_BATCH_STATEMENTS = 50

function inChunks<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size))
  return chunks
}

/** Two requests naming the same id is a conflict the reader can be told about, not a database fault. */
function isConstraintFailure(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(error.message)
}

export class NavStore {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  async categoryRows(): Promise<NavCategoryRow[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM nav_categories WHERE user_id = ?1 ORDER BY parent_id IS NOT NULL, sort_order ASC, created_at ASC')
      .bind(this.userId)
      .all<NavCategoryRow>()
    return results
  }

  async categories(): Promise<NavCategory[]> {
    return (await this.categoryRows()).map(rowToCategory)
  }

  async category(id: string): Promise<NavCategoryRow | null> {
    return await this.db
      .prepare('SELECT * FROM nav_categories WHERE user_id = ?1 AND id = ?2')
      .bind(this.userId, id)
      .first<NavCategoryRow>()
  }

  async linkRows(): Promise<NavLinkRow[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM nav_links WHERE user_id = ?1 ORDER BY created_at ASC, id ASC')
      .bind(this.userId)
      .all<NavLinkRow>()
    return results
  }

  async links(): Promise<NavLink[]> {
    const [rows, tags] = await Promise.all([this.linkRows(), this.linkTagRows()])
    return this.withTags(rows.map(rowToLink), tags)
  }

  private async linkTagRows(): Promise<Array<{ link_id: string; tag: string }>> {
    const { results } = await this.db.prepare('SELECT link_id, tag FROM nav_link_tags WHERE user_id = ?1 ORDER BY tag ASC').bind(this.userId).all<{ link_id: string; tag: string }>()
    return results
  }

  private withTags(links: NavLink[], rows: Array<{ link_id: string; tag: string }>): NavLink[] {
    const byLink = new Map<string, string[]>()
    for (const row of rows) {
      const tags = byLink.get(row.link_id) ?? []
      tags.push(row.tag)
      byLink.set(row.link_id, tags)
    }
    return links.map((link) => ({ ...link, tags: byLink.get(link.id) ?? [] }))
  }

  private async linkHealthRows(): Promise<Array<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }>> {
    const { results } = await this.db.prepare('SELECT link_id, level, status, error_code, checked_at FROM nav_link_health WHERE user_id = ?1').bind(this.userId).all<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }>()
    return results
  }

  private withHealth(links: NavLink[], rows: Array<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }>): NavLink[] {
    const byLink = new Map(rows.map((row) => [row.link_id, row]))
    return links.map((link) => {
      const row = byLink.get(link.id)
      return row ? { ...link, health: { level: row.level, status: row.status, checkedAt: row.checked_at, ...(row.error_code ? { errorCode: row.error_code as NavLinkHealth['errorCode'] } : {}) } } : link
    })
  }

  async setLinkTags(id: string, tags: readonly string[]): Promise<void> {
    const normalized = normalizeNavTags(tags)
    const statements: D1PreparedStatement[] = [this.db.prepare('DELETE FROM nav_link_tags WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id)]
    for (const tag of normalized) statements.push(this.db.prepare('INSERT INTO nav_link_tags (user_id, link_id, tag) VALUES (?1, ?2, ?3)').bind(this.userId, id, tag))
    for (const chunk of inChunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
  }

  async visits(): Promise<Record<string, NavVisit>> {
    const { results } = await this.db
      .prepare('SELECT link_id, last_visited_at, visit_count FROM nav_link_visits WHERE user_id = ?1')
      .bind(this.userId)
      .all<{ link_id: string; last_visited_at: number; visit_count: number }>()
    return Object.fromEntries(results.map((row) => [row.link_id, { lastVisitedAt: row.last_visited_at, visitCount: row.visit_count }]))
  }

  async bootstrap(unlocked: ReadonlySet<string>, offset = 0): Promise<NavBootstrap> {
    const [categoryRows, linkRows, tagRows, healthRows, archived, visits, display, search, ai, webdav] = await Promise.all([
      this.categoryRows(),
      this.linkRows(),
      this.linkTagRows(),
      this.linkHealthRows(),
      archivedLinkIds(this.db, this.userId),
      this.visits(),
      this.settingsGroup('display'),
      this.settingsGroup('search'),
      this.settingsGroup('ai'),
      this.webdavSettings(),
    ])
    const categories = categoryRows.map(rowToCategory)
    // What the reader may not see stays unsent, rather than sent and hidden by the client: a locked
    // folder's contents, down to the names of the folders inside it, are the thing being protected.
    const behind = categoriesBehindLock(categories, unlocked)
    const visible = this.withHealth(this.withTags(visibleLinks(linkRows.map(rowToLink), categories, unlocked), tagRows), healthRows)
      .map((link) => archived.has(link.id) ? { ...link, archived: true } : link)
    const counts = countVisibleLinks(visible)
    const visibleIds = new Set(visible.map((link) => link.id))
    const tags = [...new Set(tagRows.filter((row) => visibleIds.has(row.link_id)).map((row) => row.tag))].sort((left, right) => left.localeCompare(right))
    if (visible.length <= NAV_LIMITS.pageSize) {
      return {
        categories: categories.filter((category) => !behind.has(category.id)),
        links: visible,
        visits,
        settings: { display, search, ai },
        webdav,
        counts,
        serverTime: Date.now(),
        tags,
      }
    }
    const pinned = visible.filter((link) => link.pinned).sort((left, right) => left.pinnedOrder - right.pinnedOrder)
    const normal = visible.filter((link) => !link.pinned).sort((left, right) => left.sortOrder - right.sortOrder)
    const combined = [...pinned, ...normal]
    const page = combined.slice(offset, offset + NAV_LIMITS.pageSize)
    const byId = new Map(visible.map((link) => [link.id, link]))
    const recentLinks = Object.entries(visits)
      .filter(([id, visit]) => visit.lastVisitedAt > 0 && byId.has(id))
      .sort((left, right) => right[1].lastVisitedAt - left[1].lastVisitedAt)
      .slice(0, display.recentLinksCount)
      .map(([id]) => byId.get(id)!)
    const frequentLinks = Object.entries(visits)
      .filter(([id, visit]) => visit.visitCount > 0 && byId.has(id))
      .sort((left, right) => right[1].visitCount - left[1].visitCount || right[1].lastVisitedAt - left[1].lastVisitedAt)
      .slice(0, display.frequentLinksCount)
      .map(([id]) => ({ link: byId.get(id)!, count: visits[id]!.visitCount }))
    const included = new Set([...page, ...recentLinks, ...frequentLinks.map((entry) => entry.link)].map((link) => link.id))
    return {
      categories: categories.filter((category) => !behind.has(category.id)),
      links: page,
      visits: Object.fromEntries(Object.entries(visits).filter(([id]) => included.has(id))),
      settings: { display, search, ai },
      webdav,
      counts,
      serverTime: Date.now(),
      tags,
      nextOffset: offset + page.length < combined.length ? offset + page.length : null,
      pinnedTotal: pinned.length,
      normalTotal: normal.length,
      recentLinks,
      frequentLinks,
    }
  }

  async search(unlocked: ReadonlySet<string>, query: string, categoryId: string | null, includeChildren: boolean, offset = 0, tag: string | null = null): Promise<NavSearchResult> {
    const categories = await this.categories()
    const [links, healthRows, archived, archiveMatches] = await Promise.all([
      this.links(),
      this.linkHealthRows(),
      archivedLinkIds(this.db, this.userId),
      archiveSearchMatches(this.db, this.userId, query),
    ])
    const visible = this.withHealth(visibleLinks(links, categories, unlocked), healthRows)
      .map((link) => archived.has(link.id) ? { ...link, archived: true } : link)
    const scope = categoryId ? new Set([categoryId, ...(includeChildren ? categories.filter((category) => category.parentId === categoryId).map((category) => category.id) : [])]) : null
    const matchesQuery = navSearchMatcher(query)
    const matches = visible
      .filter((link) => (!scope || scope.has(link.categoryId)) && (!tag || link.tags.includes(tag)) && (matchesQuery(link) || archiveMatches.has(link.id)))
      .sort((left, right) => navSearchRank(left, query) - navSearchRank(right, query) || Number(right.pinned) - Number(left.pinned) || (left.pinned ? left.pinnedOrder - right.pinnedOrder : left.sortOrder - right.sortOrder) || left.createdAt - right.createdAt || left.id.localeCompare(right.id))
    const page = matches.slice(offset, offset + NAV_LIMITS.pageSize)
    const pinnedTotal = matches.filter((link) => link.pinned).length
    return {
      links: page,
      total: matches.length,
      nextOffset: offset + page.length < matches.length ? offset + page.length : null,
      pinnedTotal,
      normalTotal: matches.length - pinnedTotal,
    }
  }

  async settingsGroup(key: 'display'): Promise<NavDisplaySettings>
  async settingsGroup(key: 'search'): Promise<NavSearchSettings>
  async settingsGroup(key: 'ai'): Promise<NavAiSettings>
  async settingsGroup(key: 'display' | 'search' | 'ai'): Promise<NavDisplaySettings | NavSearchSettings | NavAiSettings> {
    const row = await this.db
      .prepare('SELECT value FROM nav_settings WHERE user_id = ?1 AND key = ?2')
      .bind(this.userId, key)
      .first<{ value: string }>()
    const raw = row ? safeJson(row.value, `settings ${key}`) : null
    if (key === 'display') return parseDisplaySettings(raw)
    if (key === 'search') return parseSearchSettings(raw)
    return parseAiSettings(raw)
  }

  async saveSettingsGroup(key: 'display' | 'search' | 'ai', value: unknown): Promise<void> {
    await this.db
      .prepare(`INSERT INTO nav_settings (user_id, key, value, updated_at) VALUES (?1, ?2, ?3, ?4)
        ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .bind(this.userId, key, JSON.stringify(value), Date.now())
      .run()
  }

  async settings(): Promise<{ display: NavDisplaySettings; search: NavSearchSettings; ai: NavAiSettings }> {
    const [display, search, ai] = await Promise.all([
      this.settingsGroup('display'),
      this.settingsGroup('search'),
      this.settingsGroup('ai'),
    ])
    return { display, search, ai }
  }

  async webdavConfig(): Promise<{ url: string; username: string }> {
    const row = await this.db
      .prepare("SELECT value FROM nav_settings WHERE user_id = ?1 AND key = 'webdav'")
      .bind(this.userId)
      .first<{ value: string }>()
    const raw = row ? safeJson(row.value, 'webdav settings') : null
    const value = raw && typeof raw === 'object' ? raw as { url?: unknown; username?: unknown } : {}
    return {
      url: typeof value.url === 'string' ? value.url.slice(0, 2048) : '',
      username: typeof value.username === 'string' ? value.username.slice(0, 200) : '',
    }
  }

  async saveWebdavConfig(url: string, username: string): Promise<void> {
    await this.db
      .prepare(`INSERT INTO nav_settings (user_id, key, value, updated_at) VALUES (?1, 'webdav', ?2, ?3)
        ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .bind(this.userId, JSON.stringify({ url, username }), Date.now())
      .run()
  }

  async webdavSecret(): Promise<string | null> {
    const row = await this.db
      .prepare("SELECT ciphertext FROM nav_secrets WHERE user_id = ?1 AND key = 'webdav'")
      .bind(this.userId)
      .first<{ ciphertext: string }>()
    return row?.ciphertext ?? null
  }

  async saveWebdavSecret(ciphertext: string): Promise<void> {
    await this.db
      .prepare(`INSERT INTO nav_secrets (user_id, key, ciphertext, hint, updated_at) VALUES (?1, 'webdav', ?2, '{}', ?3)
        ON CONFLICT(user_id, key) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`)
      .bind(this.userId, ciphertext, Date.now())
      .run()
  }

  async clearWebdavSecret(): Promise<void> {
    await this.db.prepare("DELETE FROM nav_secrets WHERE user_id = ?1 AND key = 'webdav'").bind(this.userId).run()
  }

  async webdavSettings(): Promise<{ url: string; username: string; hasPassword: boolean }> {
    const [config, secret] = await Promise.all([this.webdavConfig(), this.webdavSecret()])
    return { ...config, hasPassword: Boolean(secret) }
  }

  async backupState(): Promise<NavBackupState> {
    const row = await this.db
      .prepare("SELECT value FROM nav_settings WHERE user_id = ?1 AND key = 'backup'")
      .bind(this.userId)
      .first<{ value: string }>()
    return parseNavBackupState(row ? safeJson(row.value, 'backup state') : null)
  }

  async saveBackupState(state: NavBackupState): Promise<void> {
    await this.db
      .prepare(`INSERT INTO nav_settings (user_id, key, value, updated_at) VALUES (?1, 'backup', ?2, ?3)
        ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .bind(this.userId, JSON.stringify(state), Date.now())
      .run()
  }

  async createCategory(input: NavCategoryInput): Promise<NavCategory> {
    if (input.parentId) {
      const parent = await this.category(input.parentId)
      if (!parent || parent.parent_id) throw ApiError.badRequest('Parent category not found')
    }
    const id = input.id ?? newId()
    const existing = await this.category(id)
    if (existing) throw ApiError.conflict('Category already exists')
    const sortOrder = input.sortOrder ?? await this.nextCategorySort(input.parentId)
    try {
      await this.db
        .prepare(`INSERT INTO nav_categories (id, user_id, name, icon, parent_id, password_hash, use_default_password, sort_order, created_at, updated_at, kind)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`)
        .bind(id, this.userId, input.name, input.icon, input.parentId, input.passwordHash, input.useDefaultPassword ? 1 : 0, sortOrder, Date.now(), Date.now(), input.kind ?? 'normal')
        .run()
    } catch (error) {
      // The read above cannot be the guard: two requests that both see "not there" both insert, and the
      // loser has to be told 409 rather than have a constraint error surface as a 500.
      if (isConstraintFailure(error)) throw ApiError.conflict('Category already exists')
      throw error
    }
    return rowToCategory((await this.category(id))!)
  }

  async nextCategorySort(parentId: string | null): Promise<number> {
    const row = parentId
      ? await this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM nav_categories WHERE user_id = ?1 AND parent_id = ?2').bind(this.userId, parentId).first<{ n: number }>()
      : await this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM nav_categories WHERE user_id = ?1 AND parent_id IS NULL').bind(this.userId).first<{ n: number }>()
    return row?.n ?? 0
  }

  async updateCategory(id: string, patch: { name?: string; icon?: string; passwordHash?: string | null; useDefaultPassword?: boolean; sortOrder?: number }): Promise<NavCategory> {
    const existing = await this.category(id)
    if (!existing) throw ApiError.notFound('Category not found')
    const fields: string[] = []
    const args: unknown[] = []
    const push = (column: string, value: unknown): void => {
      fields.push(`${column} = ?${args.length + 1}`)
      args.push(value)
    }
    if (patch.name !== undefined) push('name', patch.name)
    if (patch.icon !== undefined) push('icon', patch.icon)
    if (patch.passwordHash !== undefined) push('password_hash', patch.passwordHash)
    if (patch.useDefaultPassword !== undefined) push('use_default_password', patch.useDefaultPassword ? 1 : 0)
    if (patch.sortOrder !== undefined) push('sort_order', patch.sortOrder)
    if (fields.length) {
      push('updated_at', Date.now())
      await this.db.prepare(`UPDATE nav_categories SET ${fields.join(', ')} WHERE user_id = ?${args.length + 1} AND id = ?${args.length + 2}`)
        .bind(...args, this.userId, id)
        .run()
    }
    return rowToCategory((await this.category(id))!)
  }

  async deleteCategory(id: string, fallbackCategoryId: string): Promise<void> {
    const existing = await this.category(id)
    if (!existing) throw ApiError.notFound('Category not found')
    const fallback = await this.category(fallbackCategoryId)
    if (!fallback || fallbackCategoryId === id) throw ApiError.badRequest('Fallback category not found')
    const children = (await this.categoryRows()).filter((row) => row.parent_id === id)
    if (children.some((row) => row.id === fallbackCategoryId)) throw ApiError.badRequest('Fallback cannot be a child of the deleted category')
    const ids = [id, ...children.map((row) => row.id)]
    const now = Date.now()
    // A batch is one transaction and D1 bounds it by statement count, so nothing here may grow with the
    // tree. The two sweep statements ride on an id chunk of their own (the IN list is what binds), and the
    // per-category deletes go out in their own chunks. A run interrupted between chunks leaves a superset
    // — links partly moved, categories still there — and deleting again finishes it, which is the same
    // contract the restore path documents.
    const movedLinks: Array<{ id: string }> = []
    for (let index = 0; index < ids.length; index += 90) {
      const chunk = ids.slice(index, index + 90)
      const placeholders = chunk.map((_, position) => `?${position + 2}`).join(', ')
      const { results } = await this.db.prepare(`SELECT id FROM nav_links WHERE user_id = ?1 AND category_id IN (${placeholders}) ORDER BY sort_order ASC, id ASC`)
        .bind(this.userId, ...chunk).all<{ id: string }>()
      movedLinks.push(...results)
      await this.db.batch([
        this.db.prepare(`DELETE FROM nav_category_unlocks WHERE user_id = ?1 AND category_id IN (${placeholders})`)
          .bind(this.userId, ...chunk),
      ])
    }
    const base = await this.nextLinkSort(fallbackCategoryId)
    for (let index = 0; index < movedLinks.length; index += MAX_BATCH_STATEMENTS) {
      const chunk = movedLinks.slice(index, index + MAX_BATCH_STATEMENTS)
      await this.db.batch(chunk.map((link, offset) => this.db
        .prepare('UPDATE nav_links SET category_id = ?1, sort_order = ?2, updated_at = ?3 WHERE user_id = ?4 AND id = ?5')
        .bind(fallbackCategoryId, base + index + offset, now, this.userId, link.id)))
    }
    for (const chunk of inChunks(ids, MAX_BATCH_STATEMENTS)) {
      await this.db.batch(chunk.map((categoryId) => this.db.prepare('DELETE FROM nav_categories WHERE user_id = ?1 AND id = ?2').bind(this.userId, categoryId)))
    }
  }

  async reorderCategories(parentId: string | null, orderedIds: readonly string[], hiddenCategoryIds?: ReadonlySet<string>): Promise<void> {
    const rows = await this.categoryRows()
    const group = rows.filter((row) => (row.parent_id ?? null) === parentId).map((row) => row.id)
    const groupSet = new Set(group)
    // Naming something that is not in this group is still an error — that is how a request carrying another
    // tenant's id gets refused — and a repeated id would silently collapse the order.
    if (new Set(orderedIds).size !== orderedIds.length || orderedIds.some((id) => !groupSet.has(id))) {
      throw ApiError.badRequest('Order must name each category in this group once')
    }
    // A reader who cannot see a locked category cannot order it either, so completeness is judged over the
    // visible group; locked siblings keep the position they already have.
    const visible = group.filter((id) => !hiddenCategoryIds?.has(id))
    if (!sameSet(visible, orderedIds.filter((id) => !hiddenCategoryIds?.has(id)))) {
      throw ApiError.badRequest('Order must cover every visible category in this group')
    }
    const visibleOrder = orderedIds.filter((id) => !hiddenCategoryIds?.has(id))
    let visibleIndex = 0
    const merged = group.map((id) => hiddenCategoryIds?.has(id) ? id : visibleOrder[visibleIndex++]!)
    const first = merged.findIndex((id, index) => id !== group[index])
    if (first < 0) return
    let last = merged.length - 1
    while (last > first && merged[last] === group[last]) last -= 1
    const statements = merged.slice(first, last + 1).map((id, offset) =>
      this.db.prepare('UPDATE nav_categories SET sort_order = ?1, updated_at = ?2 WHERE user_id = ?3 AND id = ?4').bind(first + offset, Date.now(), this.userId, id),
    )
    for (const chunk of inChunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
  }

  async createLink(input: NavLinkInput): Promise<NavLink> {
    const category = await this.category(input.categoryId)
    if (!category) throw ApiError.badRequest('Category not found')
    const id = input.id ?? newId()
    if (await this.db.prepare('SELECT 1 FROM nav_links WHERE user_id = ?1 AND id = ?2').bind(this.userId, id).first()) throw ApiError.conflict('Link already exists')
    const now = Date.now()
    // The neighbour position is computed inside the INSERT instead of being read first: two tabs creating
    // a link at the same moment otherwise both observe the same MAX and both claim it.
    try {
      await this.db
        .prepare(`INSERT INTO nav_links (id, user_id, title, url, icon, description, category_id, pinned, pinned_order, sort_order, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
          CASE WHEN ?8 = 1 THEN (SELECT COALESCE(MAX(pinned_order), -1) + 1 FROM nav_links WHERE user_id = ?2 AND pinned = 1) ELSE 0 END,
          (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM nav_links WHERE user_id = ?2 AND category_id = ?7),
          ?9, ?9)`)
        .bind(id, this.userId, input.title, input.url, input.icon, input.description, input.categoryId, input.pinned ? 1 : 0, now)
        .run()
    } catch (error) {
      if (isConstraintFailure(error)) throw ApiError.conflict('Link already exists')
      throw error
    }
    const tags = normalizeNavTags(input.tags ?? [])
    await this.setLinkTags(id, tags)
    return { ...rowToLink((await this.linkRow(id))!), tags }
  }

  async linkRow(id: string): Promise<NavLinkRow | null> {
    return await this.db.prepare('SELECT * FROM nav_links WHERE user_id = ?1 AND id = ?2').bind(this.userId, id).first<NavLinkRow>()
  }

  async nextLinkSort(categoryId: string): Promise<number> {
    const row = await this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM nav_links WHERE user_id = ?1 AND category_id = ?2').bind(this.userId, categoryId).first<{ n: number }>()
    return row?.n ?? 0
  }

  async updateLink(id: string, patch: NavLinkPatch): Promise<NavLink> {
    const existing = await this.linkRow(id)
    if (!existing) throw ApiError.notFound('Link not found')
    const fields: string[] = []
    const args: unknown[] = []
    const push = (column: string, value: unknown): void => {
      fields.push(`${column} = ?${args.length + 1}`)
      args.push(value)
    }
    if (patch.title !== undefined) push('title', patch.title)
    if (patch.url !== undefined) push('url', patch.url)
    if (patch.icon !== undefined) push('icon', patch.icon)
    if (patch.description !== undefined) push('description', patch.description)
    if (patch.categoryId !== undefined && patch.categoryId !== existing.category_id) {
      if (!(await this.category(patch.categoryId))) throw ApiError.badRequest('Category not found')
      push('category_id', patch.categoryId)
      // Same rule as the INSERT above: the slot is chosen by the statement, because two tabs moving links
      // into one folder at the same moment both read the same MAX and both write it.
      fields.push(`sort_order = (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM nav_links WHERE user_id = ?${args.length + 1} AND category_id = ?${args.length + 2})`)
      args.push(this.userId, patch.categoryId)
    }
    if (patch.pinned !== undefined) {
      push('pinned', patch.pinned ? 1 : 0)
      if (patch.pinned && existing.pinned === 0) {
        fields.push(`pinned_order = (SELECT COALESCE(MAX(pinned_order), -1) + 1 FROM nav_links WHERE user_id = ?${args.length + 1} AND pinned = 1)`)
        args.push(this.userId)
      } else if (!patch.pinned) push('pinned_order', 0)
    }
    if (!fields.length && patch.tags === undefined) {
      const tags = (await this.linkTagRows()).filter((row) => row.link_id === id).map((row) => row.tag)
      return { ...rowToLink(existing), tags }
    }
    if (fields.length || patch.tags !== undefined) {
      push('updated_at', Date.now())
      await this.db.prepare(`UPDATE nav_links SET ${fields.join(', ')} WHERE user_id = ?${args.length + 1} AND id = ?${args.length + 2}`)
        .bind(...args, this.userId, id)
        .run()
    }
    const tags = patch.tags === undefined
      ? (await this.linkTagRows()).filter((row) => row.link_id === id).map((row) => row.tag)
      : normalizeNavTags(patch.tags)
    if (patch.tags !== undefined) await this.setLinkTags(id, tags)
    if (patch.url !== undefined) {
      await this.db.batch([
        this.db.prepare('DELETE FROM nav_link_health WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id),
        this.db.prepare('DELETE FROM nav_archives WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id),
        this.db.prepare('DELETE FROM nav_archive_fts WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id),
      ])
    }
    return { ...rowToLink((await this.linkRow(id))!), tags }
  }

  async deleteLink(id: string): Promise<void> {
    const existing = await this.linkRow(id)
    if (!existing) throw ApiError.notFound('Link not found')
    await this.deleteLinks([id])
  }

  async reorderLinks(scope: 'pinned' | 'category', orderedIds: readonly string[], categoryId?: string, hiddenCategoryIds?: ReadonlySet<string>): Promise<void> {
    // The group being renumbered, read from the index that already covers it — a drag inside one folder has
    // no business loading the account's whole list to find its neighbours, and the ids it must cover come
    // from that group either way.
    const pinnedRows = scope === 'pinned'
      ? (await this.db
        .prepare('SELECT id, category_id FROM nav_links WHERE user_id = ?1 AND pinned = 1 ORDER BY pinned_order ASC, created_at ASC')
        .bind(this.userId)
        .all<{ id: string; category_id: string }>()).results
      : []
    const group = scope === 'pinned'
      ? pinnedRows.map((row) => row.id)
      : (await this.db
        .prepare('SELECT id FROM nav_links WHERE user_id = ?1 AND category_id = ?2 AND pinned = 0 ORDER BY sort_order ASC, created_at ASC')
        .bind(this.userId, categoryId ?? '')
        .all<{ id: string }>()).results
        .map((row) => row.id)
    const categoryById = new Map(pinnedRows.map((row) => [row.id, row.category_id]))
    const visible = group.filter((id) => {
      if (scope !== 'pinned') return true
      return !hiddenCategoryIds?.has(categoryById.get(id)!)
    })
    if (!sameSet(visible, orderedIds)) throw new ApiError(409, 'nav_order_mismatch', 'The list changed; refresh and try again')
    const visibleOrder = [...orderedIds]
    const visibleSet = new Set(visible)
    let visibleIndex = 0
    const merged = group.map((id) => visibleSet.has(id) ? visibleOrder[visibleIndex++]! : id)
    const first = merged.findIndex((id, index) => id !== group[index])
    if (first < 0) return
    let last = merged.length - 1
    while (last > first && merged[last] === group[last]) last -= 1
    const column = scope === 'pinned' ? 'pinned_order' : 'sort_order'
    // `0` already answers "not pinned" for every unpinned row, so the head of the pinned list takes 1
    // rather than sharing one value with two meanings.
    const offset = scope === 'pinned' ? 1 : 0
    const statements = merged.slice(first, last + 1).map((id, index) =>
      this.db.prepare(`UPDATE nav_links SET ${column} = ?1, updated_at = ?2 WHERE user_id = ?3 AND id = ?4`).bind(first + index + offset, Date.now(), this.userId, id),
    )
    for (const chunk of inChunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
  }

  /**
   * The rows behind these ids, read by key.
   *
   * Every write path used to call `linkRows()` — the tenant's whole list — just to check that a handful of
   * ids belongs to this account, so the cost of opening one bookmark followed the size of the collection
   * (measured on a same-shape table: 34ms of read at 10k rows against 0.07ms for the keyed lookup). One
   * batch of ≤90-id statements is a single round trip and reads exactly the ids named.
   */
  async linksByIds(ids: readonly string[]): Promise<NavLinkRow[]> {
    const unique = [...new Set(ids)]
    const chunks = inChunks(unique, 90)
    if (!chunks.length) return []
    const statements = chunks.map((chunk) => this.db
      .prepare(`SELECT * FROM nav_links WHERE user_id = ?1 AND id IN (${chunk.map((_, i) => `?${i + 2}`).join(', ')})`)
      .bind(this.userId, ...chunk))
    const pages = await this.db.batch<NavLinkRow>(statements)
    return pages.flatMap((page) => page.results ?? [])
  }

  /** How many bookmarks the account holds. A count, so a limit check costs one row of output, not the list. */
  async countLinks(): Promise<number> {
    const row = await this.db
      .prepare('SELECT COUNT(*) AS n FROM nav_links WHERE user_id = ?1')
      .bind(this.userId)
      .first<{ n: number | bigint }>()
    return Number(row?.n ?? 0)
  }

  async existingLinkIds(): Promise<Set<string>> {
    const { results } = await this.db
      .prepare('SELECT id FROM nav_links WHERE user_id = ?1')
      .bind(this.userId)
      .all<{ id: string }>()
    return new Set(results.map((row) => row.id))
  }

  /** Only the stored URLs, for the dedup set an import needs — one column instead of twelve per row. */
  async existingLinkUrls(): Promise<Set<string>> {
    const { results } = await this.db
      .prepare('SELECT url FROM nav_links WHERE user_id = ?1')
      .bind(this.userId)
      .all<{ url: string }>()
    return new Set(results.map((row) => row.url))
  }

  async recordVisits(batchId: string, entries: readonly { linkId: string; count: number }[], hiddenCategoryIds?: ReadonlySet<string>): Promise<void> {
    if (!entries.length) return
    const claimed = await this.db.prepare('INSERT OR IGNORE INTO nav_visit_batches (user_id, batch_id, created_at) VALUES (?1, ?2, ?3)')
      .bind(this.userId, batchId, Date.now()).run()
    if (!claimed.meta.changes) return
    const owned = new Set((await this.linksByIds(entries.map((entry) => entry.linkId)))
      .filter((row) => !hiddenCategoryIds?.has(row.category_id))
      .map((row) => row.id))
    const now = Date.now()
    const statements = entries
      .filter((entry) => owned.has(entry.linkId))
      .map((entry) => this.db
        .prepare(`INSERT INTO nav_link_visits (user_id, link_id, last_visited_at, visit_count) VALUES (?1, ?2, ?3, ?4)
          ON CONFLICT(user_id, link_id) DO UPDATE SET visit_count = visit_count + excluded.visit_count, last_visited_at = MAX(last_visited_at, excluded.last_visited_at)`)
        .bind(this.userId, entry.linkId, now, entry.count))
    for (const chunk of inChunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
  }

  async deleteLinks(ids: readonly string[]): Promise<{ deleted: number; failed: string[] }> {
    const ownedRows = await this.linksByIds(ids)
    const owned = new Set(ownedRows.map((row) => row.id))
    const valid = ids.filter((id) => owned.has(id))
    if (valid.length) {
      const [tagRows, visits] = await Promise.all([this.linkTagRows(), this.visits()])
      const tagsByLink = new Map<string, string[]>()
      for (const row of tagRows) {
        const tags = tagsByLink.get(row.link_id) ?? []
        tags.push(row.tag)
        tagsByLink.set(row.link_id, tags)
      }
      const byId = new Map(ownedRows.map((row) => [row.id, row]))
      const deletedAt = Date.now()
      // Five statements per link — trash snapshot, visits, tags, health and the link itself.
      for (const chunk of inChunks(valid, Math.floor(MAX_BATCH_STATEMENTS / 5))) {
        await this.db.batch(chunk.flatMap((id) => {
          const row = byId.get(id)!
          const entry: NavTrashEntry = {
            link: { ...rowToLink(row), tags: tagsByLink.get(id) ?? [] },
            deletedAt,
            ...(visits[id] ? { visit: visits[id] } : {}),
          }
          return [
            this.db.prepare(`INSERT INTO nav_trash (user_id, link_id, payload, deleted_at) VALUES (?1, ?2, ?3, ?4)
              ON CONFLICT(user_id, link_id) DO UPDATE SET payload = excluded.payload, deleted_at = excluded.deleted_at`)
              .bind(this.userId, id, JSON.stringify(entry), deletedAt),
            this.db.prepare('DELETE FROM nav_link_visits WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id),
            this.db.prepare('DELETE FROM nav_link_tags WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id),
            this.db.prepare('DELETE FROM nav_link_health WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id),
            this.db.prepare('DELETE FROM nav_links WHERE user_id = ?1 AND id = ?2').bind(this.userId, id),
          ]
        }))
      }
    }
    return { deleted: valid.length, failed: ids.filter((id) => !owned.has(id)) }
  }

  private parseTrash(row: { link_id: string; payload: string; deleted_at: number }): NavTrashEntry | null {
    try {
      const parsed = JSON.parse(row.payload) as Partial<NavTrashEntry>
      if (!parsed.link || typeof parsed.link.id !== 'string' || typeof parsed.link.title !== 'string' || typeof parsed.link.url !== 'string') {
        console.warn('[inkstone] Navigation trash payload is invalid:', row.link_id)
        return null
      }
      return { link: { ...parsed.link, tags: parsed.link.tags ?? [] }, deletedAt: row.deleted_at, ...(parsed.visit ? { visit: parsed.visit } : {}) }
    } catch (error) {
      console.warn('[inkstone] Navigation trash payload could not be read:', { linkId: row.link_id, error })
      return null
    }
  }

  async trash(): Promise<NavTrashEntry[]> {
    const { results } = await this.db.prepare('SELECT link_id, payload, deleted_at FROM nav_trash WHERE user_id = ?1 ORDER BY deleted_at DESC, link_id ASC')
      .bind(this.userId).all<{ link_id: string; payload: string; deleted_at: number }>()
    return results.map((row) => this.parseTrash(row)).filter((entry): entry is NavTrashEntry => entry !== null)
  }

  async restoreTrash(id: string, fallbackCategoryId?: string): Promise<NavLink> {
    const row = await this.db.prepare('SELECT link_id, payload, deleted_at FROM nav_trash WHERE user_id = ?1 AND link_id = ?2')
      .bind(this.userId, id).first<{ link_id: string; payload: string; deleted_at: number }>()
    const entry = row ? this.parseTrash(row) : null
    if (!entry) throw ApiError.notFound('Trashed link not found')
    if (await this.linkRow(id)) throw ApiError.conflict('Link already exists')
    const categoryId = await this.category(entry.link.categoryId) ? entry.link.categoryId : fallbackCategoryId
    if (!categoryId || !(await this.category(categoryId))) throw ApiError.conflict('Choose an existing category')
    const link = { ...entry.link, categoryId }
    await this.db.prepare(`INSERT INTO nav_links (id, user_id, title, url, icon, description, category_id, pinned, pinned_order, sort_order, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
      ON CONFLICT(user_id, id) DO UPDATE SET title = excluded.title, url = excluded.url, icon = excluded.icon, description = excluded.description, category_id = excluded.category_id, pinned = excluded.pinned, pinned_order = excluded.pinned_order, sort_order = excluded.sort_order, updated_at = excluded.updated_at`)
      .bind(link.id, this.userId, link.title, link.url, link.icon, link.description, link.categoryId, link.pinned ? 1 : 0, link.pinnedOrder, link.sortOrder, link.createdAt, Date.now())
      .run()
    await this.setLinkTags(link.id, link.tags)
    if (entry.visit) {
      await this.db.prepare(`INSERT INTO nav_link_visits (user_id, link_id, last_visited_at, visit_count) VALUES (?1, ?2, ?3, ?4)
        ON CONFLICT(user_id, link_id) DO UPDATE SET visit_count = excluded.visit_count, last_visited_at = excluded.last_visited_at`)
        .bind(this.userId, link.id, entry.visit.lastVisitedAt, entry.visit.visitCount).run()
    }
    await this.db.prepare('DELETE FROM nav_trash WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id).run()
    return link
  }

  async purgeTrash(id: string): Promise<void> {
    await this.db.prepare('DELETE FROM nav_trash WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id).run()
  }

  async moveLinks(ids: readonly string[], categoryId: string): Promise<{ moved: number; failed: string[] }> {
    if (!(await this.category(categoryId))) throw ApiError.badRequest('Category not found')
    const owned = new Set((await this.linksByIds(ids)).map((row) => row.id))
    const valid = ids.filter((id) => owned.has(id))
    if (valid.length) {
      const base = await this.nextLinkSort(categoryId)
      const now = Date.now()
      const statements = valid.map((id, index) => this.db
        .prepare('UPDATE nav_links SET category_id = ?1, sort_order = ?2, updated_at = ?3 WHERE user_id = ?4 AND id = ?5')
        .bind(categoryId, base + index, now, this.userId, id))
      for (const chunk of inChunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
    }
    return { moved: valid.length, failed: ids.filter((id) => !owned.has(id)) }
  }

  async tagLinks(ids: readonly string[], tags: readonly string[]): Promise<{ tagged: string[]; failed: string[] }> {
    const owned = new Set((await this.linksByIds(ids)).map((row) => row.id))
    const valid = ids.filter((id) => owned.has(id))
    const normalized = normalizeNavTags(tags)
    const now = Date.now()
    const statements: D1PreparedStatement[] = []
    for (const id of valid) {
      statements.push(this.db.prepare('DELETE FROM nav_link_tags WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id))
      statements.push(this.db.prepare('UPDATE nav_links SET updated_at = ?1 WHERE user_id = ?2 AND id = ?3').bind(now, this.userId, id))
      for (const tag of normalized) statements.push(this.db.prepare('INSERT INTO nav_link_tags (user_id, link_id, tag) VALUES (?1, ?2, ?3)').bind(this.userId, id, tag))
    }
    for (const chunk of inChunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
    return { tagged: valid, failed: ids.filter((id) => !owned.has(id)) }
  }

  async rewriteLinks(ids: readonly string[], template: string): Promise<{ updated: { id: string; url: string }[]; failed: { id: string; error: string }[] }> {
    const rows = new Map((await this.linksByIds(ids)).map((row) => [row.id, row]))
    const updated: { id: string; url: string }[] = []
    const failed: { id: string; error: string }[] = []
    const statements: D1PreparedStatement[] = []
    const now = Date.now()
    for (const id of ids) {
      const row = rows.get(id)
      if (!row) {
        failed.push({ id, error: 'not_found' })
        continue
      }
      let next = template.trim()
      if (next.includes('{old}')) {
        next = next.split('{old}').join(row.url)
      } else {
        if (next.includes('{old_host}')) {
          try { next = next.split('{old_host}').join(new URL(row.url).host) } catch { failed.push({ id, error: 'invalid_url' }); continue }
        }
        if (next.includes('{path}')) {
          try {
            const url = new URL(row.url)
            next = next.split('{path}').join(url.pathname + url.search + url.hash)
          } catch { failed.push({ id, error: 'invalid_url' }); continue }
        }
      }
      const normalized = normalizeLinkUrl(next)
      if (!normalized) {
        failed.push({ id, error: 'invalid_url' })
        continue
      }
      // One await per link would turn a 500-link rewrite into 500 round trips; the statements are
      // collected here and shipped in bounded batches below.
      statements.push(this.db
        .prepare('UPDATE nav_links SET url = ?1, updated_at = ?2 WHERE user_id = ?3 AND id = ?4')
        .bind(normalized, now, this.userId, id))
      updated.push({ id, url: normalized })
    }
    for (const chunk of inChunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
    return { updated, failed }
  }

  /**
   * The "categories nest only one level" rule, checked against the tree as it will stand after the upsert.
   *
   * `createCategory` refuses a third level per request, but the bulk upsert writes `parent_id` straight
   * through, and the lock's visibility rule walks a bounded number of parent hops. A three-level branch
   * would therefore leave the deepest folder's links readable behind a locked root, so both bulk entry
   * points have to be held to the same shape as the single-item one.
   */
  private async assertTwoLevelTree(incoming: readonly NavImportCategory[]): Promise<void> {
    const rows = await this.categoryRows()
    const parentById = new Map(rows.map((row) => [row.id, row.parent_id ?? null]))
    for (const category of incoming) parentById.set(category.id, category.parentId)
    const childCount = new Map<string, number>()
    for (const parentId of parentById.values()) {
      if (parentId !== null) childCount.set(parentId, (childCount.get(parentId) ?? 0) + 1)
    }
    for (const category of incoming) {
      if (category.parentId === null) continue
      if (!parentById.has(category.parentId)) throw ApiError.badRequest('Unknown parent category')
      if (parentById.get(category.parentId) !== null) throw ApiError.badRequest('Categories nest only one level')
      if ((childCount.get(category.id) ?? 0) > 0) throw ApiError.badRequest('Categories nest only one level')
    }
  }

  async importData(
    categories: readonly NavImportCategory[],
    links: readonly NavImportLink[],
    skipExisting: boolean,
    checkMergedNesting = true,
    reuseCategories = true,
    updateKind = false,
    excludedCategoryIds: ReadonlySet<string> = new Set(),
    semanticDedup = false,
  ): Promise<{
    imported: number
    importedCategories: number
    skipped: number
    categoryIds: string[]
    linkIds: string[]
    categoryIdMap: Record<string, string>
    linkIdMap: Record<string, string>
  }> {
    if (checkMergedNesting) await this.assertTwoLevelTree(categories)
    const existingUrls = skipExisting
      ? new Set([...await this.existingLinkUrls()].map((url) => semanticDedup ? semanticUrlKey(url) ?? url : url))
      : new Set<string>()
    const foreignCategories = await this.idsOwnedByAnotherUser('nav_categories', categories.map((category) => category.id))
    const foreignLinks = await this.idsOwnedByAnotherUser('nav_links', links.map((link) => link.id))
    const categoryIdMap: Record<string, string> = Object.fromEntries([...foreignCategories].map((id) => [id, newId()]))
    const linkIdMap: Record<string, string> = Object.fromEntries([...foreignLinks].map((id) => [id, newId()]))
    const existingCategories = reuseCategories ? await this.categoryRows() : []
    const reusedCategoryIds = new Set<string>()
    for (const category of categories) {
      if (categoryIdMap[category.id]) continue
      const parentId = category.parentId && categoryIdMap[category.parentId] ? categoryIdMap[category.parentId]! : category.parentId
      const existing = existingCategories.find((row) =>
        !excludedCategoryIds.has(row.id) && (row.parent_id ?? null) === parentId && row.name.toLowerCase() === category.name.toLowerCase(),
      )
      if (existing) {
        categoryIdMap[category.id] = existing.id
        reusedCategoryIds.add(category.id)
      }
    }
    const remappedCategories = categories
      .filter((category) => !reusedCategoryIds.has(category.id))
      .map((category) => ({
        ...category,
        id: categoryIdMap[category.id] ?? category.id,
        parentId: category.parentId && categoryIdMap[category.parentId] ? categoryIdMap[category.parentId]! : category.parentId,
      }))
    const remappedLinks = links.map((link) => ({
      ...link,
      id: linkIdMap[link.id] ?? link.id,
      categoryId: categoryIdMap[link.categoryId] ?? link.categoryId,
    }))
    let skipped = 0
    const now = Date.now()
    const categoryConflict = updateKind ? ', kind = excluded.kind' : ''
    for (const chunk of inChunks(remappedCategories, MAX_BATCH_STATEMENTS)) {
      await this.db.batch(chunk.map((category) => this.db
        .prepare(`INSERT INTO nav_categories (id, user_id, name, icon, parent_id, password_hash, use_default_password, sort_order, created_at, updated_at, kind)
          VALUES (?1, ?2, ?3, ?4, ?5, NULL, 0, ?6, ?7, ?7, ?8)
          ON CONFLICT(user_id, id) DO UPDATE SET name = excluded.name, icon = excluded.icon, parent_id = excluded.parent_id, sort_order = excluded.sort_order${categoryConflict}, updated_at = excluded.updated_at`)
        .bind(category.id, this.userId, category.name, category.icon, category.parentId, category.sortOrder, category.createdAt, category.kind ?? 'normal')))
    }
    const existingById = skipExisting ? new Map((await this.linksByIds(remappedLinks.map((link) => link.id))).map((row) => [row.id, row])) : new Map<string, NavLinkRow>()
    const retryIds = new Set(remappedLinks.filter((link) => {
      const row = existingById.get(link.id)
      return row && row.title === link.title && row.url === link.url && row.icon === link.icon
        && row.description === link.description && row.category_id === link.categoryId
        && Boolean(row.pinned) === link.pinned && row.pinned_order === link.pinnedOrder && row.sort_order === link.sortOrder
    }).map((link) => link.id))
    const keep = remappedLinks.filter((link) => {
      const urlKey = semanticDedup ? semanticUrlKey(link.url) ?? link.url : link.url
      if (skipExisting) {
        if (existingUrls.has(urlKey) && !retryIds.has(link.id)) {
          skipped += 1
          return false
        }
        existingUrls.add(urlKey)
      }
      return true
    })
    for (const chunk of inChunks(keep, MAX_BATCH_STATEMENTS)) {
      await this.db.batch(chunk.map((link) => this.db
        .prepare(`INSERT INTO nav_links (id, user_id, title, url, icon, description, category_id, pinned, pinned_order, sort_order, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
          ON CONFLICT(user_id, id) DO UPDATE SET title = excluded.title, url = excluded.url, icon = excluded.icon, description = excluded.description, category_id = excluded.category_id, pinned = excluded.pinned, pinned_order = excluded.pinned_order, sort_order = excluded.sort_order, updated_at = excluded.updated_at`)
        .bind(link.id, this.userId, link.title, link.url, link.icon, link.description, link.categoryId, link.pinned ? 1 : 0, link.pinnedOrder, link.sortOrder, link.createdAt, now)))
    }
    for (const chunk of inChunks(keep.map((link) => link.id), 90)) {
      const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
      await this.db.batch([
        this.db.prepare(`DELETE FROM nav_link_tags WHERE user_id = ?1 AND link_id IN (${placeholders})`).bind(this.userId, ...chunk),
        this.db.prepare(`DELETE FROM nav_link_health WHERE user_id = ?1 AND link_id IN (${placeholders})`).bind(this.userId, ...chunk),
        this.db.prepare(`DELETE FROM nav_archives WHERE user_id = ?1 AND link_id IN (${placeholders})`).bind(this.userId, ...chunk),
        this.db.prepare(`DELETE FROM nav_archive_fts WHERE user_id = ?1 AND link_id IN (${placeholders})`).bind(this.userId, ...chunk),
      ])
    }
    const tagStatements = keep.flatMap((link) => normalizeNavTags(link.tags ?? []).map((tag) =>
      this.db.prepare('INSERT INTO nav_link_tags (user_id, link_id, tag) VALUES (?1, ?2, ?3)').bind(this.userId, link.id, tag)))
    for (const chunk of inChunks(tagStatements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
    return {
      imported: keep.length,
      importedCategories: remappedCategories.length,
      skipped,
      categoryIds: categories.map((category) => categoryIdMap[category.id] ?? category.id),
      linkIds: remappedLinks.map((link) => link.id),
      categoryIdMap,
      linkIdMap,
    }
  }

  async idsOwnedByAnotherUser(table: 'nav_categories' | 'nav_links', ids: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>()
    for (let index = 0; index < ids.length; index += 90) {
      const chunk = ids.slice(index, index + 90)
      if (!chunk.length) continue
      const placeholders = chunk.map((_, i) => `?${i + 2}`).join(', ')
      const { results } = await this.db
        .prepare(`SELECT id FROM ${table} WHERE user_id <> ?1 AND id IN (${placeholders})`)
        .bind(this.userId, ...chunk)
        .all<{ id: string }>()
      for (const row of results) out.add(row.id)
    }
    return out
  }

  /**
   * Replace the whole tree with a snapshot, one restore at a time per account.
   *
   * A restore writes the incoming rows first and only then deletes what the snapshot does not contain, so a
   * failure part-way through leaves a superset — old rows still alongside the new — and a retry reconciles
   * it. What must not happen is two restores interleaving, or a restore racing a scheduled backup, which
   * would let each delete the other's work. The backup path already holds a lease; this is the same guard
   * on the entry point that writes.
   */
  async restore(backup: NavBackup): Promise<{ restoredLinks: number; restoredCategories: number; restoredVisits: number; unlockedCategoryNames: string[] }> {
    const release = await acquireLease(
      this.db,
      navWriteLeaseKey(this.userId),
      30 * 60_000,
      'A navigation restore is already running',
    )
    try {
      const result = await this.restoreSnapshot(backup)
      if (backup.settings?.display) await this.saveSettingsGroup('display', backup.settings.display)
      if (backup.settings?.search) await this.saveSettingsGroup('search', backup.settings.search)
      if (backup.settings?.ai) await this.saveSettingsGroup('ai', backup.settings.ai)
      return result
    } finally {
      await release()
    }
  }

  private async restoreSnapshot(backup: NavBackup): Promise<{ restoredLinks: number; restoredCategories: number; restoredVisits: number; unlockedCategoryNames: string[] }> {
    const previousCategories = await this.categoryRows()
    const previousCategoryIds = new Set(previousCategories.map((row) => row.id))
    // A snapshot replaces the tree wholesale and `NavBackupSchema` already proved it nests one level, so
    // the merged check would only see rows this very call is about to delete.
    const written = await this.importData(backup.categories, backup.links, false, false, false, true)
    const categoryIds = new Set(written.categoryIds)
    const linkIds = new Set(written.linkIds)
    const existingCategories = await this.categoryRows()
    const existingLinks = await this.linkRows()
    const removeCategories = existingCategories.map((row) => row.id).filter((id) => !categoryIds.has(id))
    const removeLinks = existingLinks.map((row) => row.id).filter((id) => !linkIds.has(id))
    for (const chunk of inChunks(removeLinks, Math.floor(MAX_BATCH_STATEMENTS / 3))) {
      await this.db.batch(chunk.flatMap((id) => [
        this.db.prepare('DELETE FROM nav_link_visits WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id),
        this.db.prepare('DELETE FROM nav_link_tags WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id),
        this.db.prepare('DELETE FROM nav_links WHERE user_id = ?1 AND id = ?2').bind(this.userId, id),
      ]))
    }
    for (const chunk of inChunks(removeCategories, Math.floor(MAX_BATCH_STATEMENTS / 2))) {
      // The unlock rows go with the categories they opened: `deleteCategory` already clears them, and a
      // snapshot that leaves one behind would let a stale token pass a folder re-created under that id.
      await this.db.batch([
        this.db.prepare(`DELETE FROM nav_category_unlocks WHERE user_id = ?1 AND category_id IN (${chunk.map((_, i) => `?${i + 2}`).join(', ')})`)
          .bind(this.userId, ...chunk),
        ...chunk.map((id) => this.db.prepare('DELETE FROM nav_categories WHERE user_id = ?1 AND id = ?2').bind(this.userId, id)),
      ])
    }
    await this.db.prepare('DELETE FROM nav_link_visits WHERE user_id = ?1').bind(this.userId).run()
    await this.db.prepare('DELETE FROM nav_trash WHERE user_id = ?1').bind(this.userId).run()
    await this.db.prepare('DELETE FROM nav_link_health WHERE user_id = ?1').bind(this.userId).run()
    await this.db.prepare('DELETE FROM nav_highlights WHERE user_id = ?1').bind(this.userId).run()
    await this.db.prepare('DELETE FROM nav_archives WHERE user_id = ?1').bind(this.userId).run()
    await this.db.prepare('DELETE FROM nav_archive_fts WHERE user_id = ?1').bind(this.userId).run()
    const visits = Object.entries(backup.visits ?? {})
      .map(([id, visit]) => [written.linkIdMap[id] ?? id, visit] as const)
      .filter(([id]) => linkIds.has(id))
    if (visits.length) {
      for (const chunk of inChunks(visits, MAX_BATCH_STATEMENTS)) {
        await this.db.batch(chunk.map(([linkId, visit]) => this.db
          .prepare(`INSERT INTO nav_link_visits (user_id, link_id, last_visited_at, visit_count) VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(user_id, link_id) DO UPDATE SET visit_count = MAX(visit_count, excluded.visit_count), last_visited_at = MAX(last_visited_at, excluded.last_visited_at)`)
          .bind(this.userId, linkId, visit.lastVisitedAt, visit.visitCount)))
      }
    }
    const unlocked = backup.categories
      .filter((category) => category.hasPassword && !previousCategoryIds.has(written.categoryIdMap[category.id] ?? category.id))
      .map((category) => category.name)
    // Report what actually landed after foreign ids were remapped, never the pre-remap snapshot shape.
    return {
      restoredLinks: written.imported,
      restoredCategories: written.importedCategories,
      restoredVisits: visits.length,
      unlockedCategoryNames: unlocked,
    }
  }
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((id) => set.has(id)) && new Set(b).size === b.length
}

function safeJson(value: string, context: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    // Without this line a damaged row and an unset one look identical from the outside: the reader finds
    // their preferences quietly back at their defaults with no way to tell which happened.
    console.warn(`[inkstone] Navigation ${context} is not valid JSON; falling back to defaults`)
    return null
  }
}
