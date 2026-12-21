
import { normalizeNavTags, NAV_LIMITS, type NavAiSettings, type NavBackupState, type NavBootstrap, type NavCategory, type NavDisplaySettings, type NavLink, type NavLinkHealth, type NavSearchResult, type NavSearchSettings, type NavVisit } from '@shared/nav/model'
import { rowToCategory, type NavCategoryRow } from './access'
import { parseAiSettings, parseDisplaySettings, parseNavBackupState, parseSearchSettings } from '@shared/nav/validation'
import { categoriesBehindLock, countVisibleLinks, navSearchMatcher, navSearchRank, rowToLink, visibleLinks, type NavLinkRow } from './selectors'
import { archivedLinkIds, archiveSearchMatches } from './archives'
import { MAX_BATCH_STATEMENTS, inChunks, safeJson } from './nav-store-support'
import { NavStoreBase } from './nav-store-base'
export abstract class NavStoreRead extends NavStoreBase {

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

  async linkTagRows(): Promise<Array<{ link_id: string; tag: string }>> {
    const { results } = await this.db.prepare('SELECT link_id, tag FROM nav_link_tags WHERE user_id = ?1 ORDER BY tag ASC').bind(this.userId).all<{ link_id: string; tag: string }>()
    return results
  }

  withTags(links: NavLink[], rows: Array<{ link_id: string; tag: string }>): NavLink[] {
    const byLink = new Map<string, string[]>()
    for (const row of rows) {
      const tags = byLink.get(row.link_id) ?? []
      tags.push(row.tag)
      byLink.set(row.link_id, tags)
    }
    return links.map((link) => ({ ...link, tags: byLink.get(link.id) ?? [] }))
  }

  async linkHealthRows(): Promise<Array<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }>> {
    const { results } = await this.db.prepare('SELECT link_id, level, status, error_code, checked_at FROM nav_link_health WHERE user_id = ?1').bind(this.userId).all<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }>()
    return results
  }

  withHealth(links: NavLink[], rows: Array<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }>): NavLink[] {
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
}
