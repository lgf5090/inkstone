
import { normalizeNavTags, NAV_LIMITS, type NavAiSettings, type NavBackupState, type NavBootstrap, type NavCategory, type NavDisplaySettings, type NavLink, type NavLinkHealth, type NavSearchResult, type NavSearchSettings, type NavVisit } from '@shared/nav/model'
import { rowToCategory, type NavCategoryRow } from './access'
import { parseAiSettings, parseDisplaySettings, parseNavBackupState, parseSearchSettings } from '@shared/nav/validation'
import { categoriesBehindLock, hiddenCategories, navSearchMatcher, navSearchRank, rowToLink, type NavLinkRow } from './selectors'
import { archiveSearchMatches } from './archives'
import { MAX_BATCH_STATEMENTS, inChunks, safeJson } from './nav-store-support'
import { NavStoreBase } from './nav-store-base'
const FALLBACK_SEARCH_LIMIT = 5000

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

  /** Links of one category with their tags, read through `(user_id, category_id)` instead of the tenant list. */
  async linksByCategory(categoryId: string): Promise<NavLink[]> {
    const { results } = await this.db
      .prepare('SELECT * FROM nav_links WHERE user_id = ?1 AND category_id = ?2 ORDER BY created_at ASC, id ASC')
      .bind(this.userId, categoryId)
      .all<NavLinkRow>()
    const ids = results.map((row) => row.id)
    const tagRows = await this.linkTagRowsByIds(ids)
    return this.withTags(results.map(rowToLink), tagRows)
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

  private async linkRowsByIds(ids: readonly string[]): Promise<NavLinkRow[]> {
    const unique = [...new Set(ids)]
    const rows: NavLinkRow[] = []
    for (const chunk of inChunks(unique, 90)) {
      const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
      const { results } = await this.db
        .prepare(`SELECT * FROM nav_links WHERE user_id = ?1 AND id IN (${placeholders})`)
        .bind(this.userId, ...chunk)
        .all<NavLinkRow>()
      rows.push(...results)
    }
    return rows
  }

  private async linkTagRowsByIds(ids: readonly string[]): Promise<Array<{ link_id: string; tag: string }>> {
    const unique = [...new Set(ids)]
    const rows: Array<{ link_id: string; tag: string }> = []
    for (const chunk of inChunks(unique, 90)) {
      const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
      const { results } = await this.db
        .prepare(`SELECT link_id, tag FROM nav_link_tags WHERE user_id = ?1 AND link_id IN (${placeholders}) ORDER BY tag ASC`)
        .bind(this.userId, ...chunk)
        .all<{ link_id: string; tag: string }>()
      rows.push(...results)
    }
    return rows
  }

  private async linkHealthRowsByIds(ids: readonly string[]): Promise<Array<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }>> {
    const unique = [...new Set(ids)]
    const rows: Array<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }> = []
    for (const chunk of inChunks(unique, 90)) {
      const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
      const { results } = await this.db
        .prepare(`SELECT link_id, level, status, error_code, checked_at FROM nav_link_health WHERE user_id = ?1 AND link_id IN (${placeholders})`)
        .bind(this.userId, ...chunk)
        .all<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }>()
      rows.push(...results)
    }
    return rows
  }

  private async archivedIdsByIds(ids: readonly string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)]
    const archived = new Set<string>()
    for (const chunk of inChunks(unique, 90)) {
      const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
      const { results } = await this.db
        .prepare(`SELECT link_id FROM nav_archives WHERE user_id = ?1 AND link_id IN (${placeholders})`)
        .bind(this.userId, ...chunk)
        .all<{ link_id: string }>()
      for (const row of results) archived.add(row.link_id)
    }
    return archived
  }

  private async visitsByIds(ids: readonly string[]): Promise<Record<string, NavVisit>> {
    const unique = [...new Set(ids)]
    const out: Record<string, NavVisit> = {}
    for (const chunk of inChunks(unique, 90)) {
      const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
      const { results } = await this.db
        .prepare(`SELECT link_id, last_visited_at, visit_count FROM nav_link_visits WHERE user_id = ?1 AND link_id IN (${placeholders})`)
        .bind(this.userId, ...chunk)
        .all<{ link_id: string; last_visited_at: number; visit_count: number }>()
      for (const row of results) out[row.link_id] = { lastVisitedAt: row.last_visited_at, visitCount: row.visit_count }
    }
    return out
  }

  async bootstrap(unlocked: ReadonlySet<string>, offset = 0): Promise<NavBootstrap> {
    const [categoryRows, display, search, ai, webdav] = await Promise.all([
      this.categoryRows(),
      this.settingsGroup('display'),
      this.settingsGroup('search'),
      this.settingsGroup('ai'),
      this.webdavSettings(),
    ])
    const categories = categoryRows.map(rowToCategory)
    const behind = categoriesBehindLock(categories, unlocked)
    const visibleCategories = categories.filter((category) => !behind.has(category.id))
    const lockedJson = JSON.stringify([...hiddenCategories(categories, unlocked)])
    const [countResult, pinnedResult] = await Promise.all([
      this.db.prepare(`SELECT category_id, COUNT(*) AS n FROM nav_links WHERE user_id = ?1 AND category_id NOT IN (SELECT value FROM json_each(?2)) GROUP BY category_id`)
        .bind(this.userId, lockedJson)
        .all<{ category_id: string; n: number | bigint }>(),
      this.db.prepare(`SELECT pinned, COUNT(*) AS n FROM nav_links WHERE user_id = ?1 AND category_id NOT IN (SELECT value FROM json_each(?2)) GROUP BY pinned`)
        .bind(this.userId, lockedJson)
        .all<{ pinned: number; n: number | bigint }>(),
    ])
    const byCategory: Record<string, number> = {}
    let total = 0
    for (const row of countResult.results) {
      const count = Number(row.n)
      byCategory[row.category_id] = count
      total += count
    }
    const counts = { total, byCategory }
    let pinnedTotal = 0
    for (const row of pinnedResult.results) if (Number(row.pinned) === 1) pinnedTotal = Number(row.n)
    const normalTotal = total - pinnedTotal
    if (total <= NAV_LIMITS.pageSize) {
      const rowResult = await this.db.prepare('SELECT * FROM nav_links WHERE user_id = ?1 AND category_id NOT IN (SELECT value FROM json_each(?2)) ORDER BY created_at ASC, id ASC')
        .bind(this.userId, lockedJson)
        .all<NavLinkRow>()
      const rows = rowResult.results
      const ids = rows.map((row) => row.id)
      const [tagRows, healthRows, archived, visits, distinctResult] = await Promise.all([
        this.linkTagRowsByIds(ids),
        this.linkHealthRowsByIds(ids),
        this.archivedIdsByIds(ids),
        this.visits(),
        this.db.prepare(`SELECT DISTINCT tag FROM nav_link_tags t WHERE t.user_id = ?1 AND EXISTS (
          SELECT 1 FROM nav_links l WHERE l.user_id = ?1 AND l.id = t.link_id
            AND l.category_id NOT IN (SELECT value FROM json_each(?2)))`)
          .bind(this.userId, lockedJson)
          .all<{ tag: string }>(),
      ])
      const visible = this.withHealth(this.withTags(rows.map(rowToLink), tagRows), healthRows)
        .map((link) => archived.has(link.id) ? { ...link, archived: true } : link)
      return {
        categories: visibleCategories,
        links: visible,
        visits,
        settings: { display, search, ai },
        webdav,
        counts,
        serverTime: Date.now(),
        tags: distinctResult.results.map((row) => row.tag).sort((left, right) => left.localeCompare(right)),
      }
    }
    const [pageResult, recentResult, frequentResult] = await Promise.all([
      this.db.prepare(`SELECT * FROM nav_links WHERE user_id = ?1 AND category_id NOT IN (SELECT value FROM json_each(?2))
        ORDER BY pinned DESC, CASE WHEN pinned = 1 THEN pinned_order ELSE sort_order END ASC, created_at ASC, id ASC
        LIMIT ?3 OFFSET ?4`)
        .bind(this.userId, lockedJson, NAV_LIMITS.pageSize, offset)
        .all<NavLinkRow>(),
      this.db.prepare(`SELECT v.link_id FROM nav_link_visits v
        JOIN nav_links l ON l.user_id = v.user_id AND l.id = v.link_id
        WHERE v.user_id = ?1 AND v.last_visited_at > 0 AND l.category_id NOT IN (SELECT value FROM json_each(?2))
        ORDER BY v.last_visited_at DESC, l.created_at ASC, l.id ASC LIMIT ?3`)
        .bind(this.userId, lockedJson, display.recentLinksCount)
        .all<{ link_id: string }>(),
      this.db.prepare(`SELECT v.link_id, v.visit_count FROM nav_link_visits v
        JOIN nav_links l ON l.user_id = v.user_id AND l.id = v.link_id
        WHERE v.user_id = ?1 AND v.visit_count > 0 AND l.category_id NOT IN (SELECT value FROM json_each(?2))
        ORDER BY v.visit_count DESC, v.last_visited_at DESC LIMIT ?3`)
        .bind(this.userId, lockedJson, display.frequentLinksCount)
        .all<{ link_id: string; visit_count: number }>(),
    ])
    const pageRows = pageResult.results
    const recentRows = recentResult.results
    const frequentRows = frequentResult.results
    const includedIds = new Set<string>([
      ...pageRows.map((row) => row.id),
      ...recentRows.map((row) => row.link_id),
      ...frequentRows.map((row) => row.link_id),
    ])
    const included = [...includedIds]
    const pageIds = new Set(pageRows.map((row) => row.id))
    const [extraRows, tagRows, healthRows, archived, visits, distinctResult] = await Promise.all([
      this.linkRowsByIds(included.filter((id) => !pageIds.has(id))),
      this.linkTagRowsByIds(included),
      this.linkHealthRowsByIds(included),
      this.archivedIdsByIds(included),
      this.visitsByIds(included),
      this.db.prepare(`SELECT DISTINCT tag FROM nav_link_tags t WHERE t.user_id = ?1 AND EXISTS (
        SELECT 1 FROM nav_links l WHERE l.user_id = ?1 AND l.id = t.link_id
          AND l.category_id NOT IN (SELECT value FROM json_each(?2)))`)
        .bind(this.userId, lockedJson)
        .all<{ tag: string }>(),
    ])
    const rowById = new Map(pageRows.map((row) => [row.id, row]))
    for (const row of extraRows) rowById.set(row.id, row)
    const linkById = new Map(
      this.withHealth(this.withTags([...rowById.values()].map(rowToLink), tagRows), healthRows)
        .map((link) => [link.id, archived.has(link.id) ? { ...link, archived: true } : link]),
    )
    const page = pageRows.map((row) => linkById.get(row.id)!).filter(Boolean)
    const recentLinks = recentRows.map((row) => linkById.get(row.link_id)).filter((link): link is NavLink => Boolean(link))
    const frequentLinks = frequentRows
      .map((row) => ({ link: linkById.get(row.link_id), count: row.visit_count }))
      .filter((entry): entry is { link: NavLink; count: number } => Boolean(entry.link))
    return {
      categories: visibleCategories,
      links: page,
      visits,
      settings: { display, search, ai },
      webdav,
      counts,
      serverTime: Date.now(),
      tags: distinctResult.results.map((row) => row.tag).sort((left, right) => left.localeCompare(right)),
      nextOffset: offset + page.length < total ? offset + page.length : null,
      pinnedTotal,
      normalTotal,
      recentLinks,
      frequentLinks,
    }
  }

  async search(unlocked: ReadonlySet<string>, query: string, categoryId: string | null, includeChildren: boolean, offset = 0, tag: string | null = null): Promise<NavSearchResult> {
    const [categories, archiveMatches] = await Promise.all([
      this.categories(),
      archiveSearchMatches(this.db, this.userId, query),
    ])
    const scope = categoryId ? [categoryId, ...(includeChildren ? categories.filter((category) => category.parentId === categoryId).map((category) => category.id) : [])] : null
    const trimmed = query.trim()
    const regexQuery = /^\/(.+)\/([a-z]*)$/s.test(trimmed)
    const casedNonAscii = [...trimmed.toLowerCase()].some((char) => char.charCodeAt(0) > 127 && char.toUpperCase() !== char.toLowerCase())
    const fallbackScan = regexQuery || casedNonAscii
    let candidates: NavLinkRow[]
    if (fallbackScan) {
      // SQLite LIKE folds ASCII only, so these queries still need JS matching, but scope, lock and tag filters
      // are pushed into SQL and the scan is bounded so one search cannot load the whole library unbounded.
      const lockedJson = JSON.stringify([...hiddenCategories(categories, unlocked)])
      const args: unknown[] = [this.userId, lockedJson]
      const where: string[] = ['user_id = ?1', 'category_id NOT IN (SELECT value FROM json_each(?2))']
      if (scope) {
        args.push(JSON.stringify(scope))
        where.push(`category_id IN (SELECT value FROM json_each(?${args.length}))`)
      }
      if (tag) {
        args.push(tag)
        where.push(`EXISTS (SELECT 1 FROM nav_link_tags t WHERE t.user_id = ?1 AND t.link_id = nav_links.id AND t.tag = ?${args.length})`)
      }
      args.push(FALLBACK_SEARCH_LIMIT)
      const startedAt = Date.now()
      const result = await this.db
        .prepare(`SELECT * FROM nav_links WHERE ${where.join(' AND ')} ORDER BY created_at ASC, id ASC LIMIT ?${args.length}`)
        .bind(...args)
        .all<NavLinkRow>()
      const elapsed = Date.now() - startedAt
      if (result.results.length >= FALLBACK_SEARCH_LIMIT || elapsed > 250) {
        console.warn('[inkstone] Navigation fallback search scan', { rows: result.results.length, ms: elapsed, bounded: result.results.length >= FALLBACK_SEARCH_LIMIT })
      }
      candidates = result.results
    } else {
      const lockedJson = JSON.stringify([...hiddenCategories(categories, unlocked)])
      const args: unknown[] = [this.userId, lockedJson]
      const where: string[] = ['user_id = ?1', 'category_id NOT IN (SELECT value FROM json_each(?2))']
      const needleChars = [...trimmed.toLowerCase()].filter((char) => char !== ' ')
      if (needleChars.length) {
        const pattern = `%${needleChars.map((char) => char.replace(/[\\%_]/g, '\\$&')).join('%')}%`
        args.push(pattern)
        const marker = `?${args.length}`
        where.push(`(title LIKE ${marker} ESCAPE '\\' OR url LIKE ${marker} ESCAPE '\\' OR COALESCE(description, '') LIKE ${marker} ESCAPE '\\' OR id IN (SELECT value FROM json_each(?${args.length + 1})))`)
        args.push(JSON.stringify([...archiveMatches]))
      } else if (archiveMatches.size) {
        args.push(JSON.stringify([...archiveMatches]))
        where.push(`id IN (SELECT value FROM json_each(?${args.length}))`)
      }
      if (scope) {
        args.push(JSON.stringify(scope))
        where.push(`category_id IN (SELECT value FROM json_each(?${args.length}))`)
      }
      if (tag) {
        args.push(tag)
        where.push(`EXISTS (SELECT 1 FROM nav_link_tags t WHERE t.user_id = ?1 AND t.link_id = nav_links.id AND t.tag = ?${args.length})`)
      }
      candidates = await this.db
        .prepare(`SELECT * FROM nav_links WHERE ${where.join(' AND ')}`)
        .bind(...args)
        .all<NavLinkRow>()
        .then((result) => result.results)
    }
    const matchesQuery = navSearchMatcher(query)
    const tagLinkIds = fallbackScan && tag
      ? new Set((await this.linkTagRowsByIds(candidates.map((row) => row.id))).filter((row) => row.tag === tag).map((row) => row.link_id))
      : null
    const filtered = candidates
      .map(rowToLink)
      .filter((link) => (!scope || scope.includes(link.categoryId))
        && (tagLinkIds === null || tagLinkIds.has(link.id))
        && (matchesQuery(link) || archiveMatches.has(link.id)))
      .sort((left, right) => navSearchRank(left, query) - navSearchRank(right, query) || Number(right.pinned) - Number(left.pinned) || (left.pinned ? left.pinnedOrder - right.pinnedOrder : left.sortOrder - right.sortOrder) || left.createdAt - right.createdAt || left.id.localeCompare(right.id))
    const pageBase = filtered.slice(offset, offset + NAV_LIMITS.pageSize)
    const pageIds = pageBase.map((link) => link.id)
    const [tagRows, healthRows, archived] = await Promise.all([this.linkTagRowsByIds(pageIds), this.linkHealthRowsByIds(pageIds), this.archivedIdsByIds(pageIds)])
    const pageById = new Map(
      this.withHealth(this.withTags(pageBase, tagRows), healthRows)
        .map((link) => [link.id, archived.has(link.id) ? { ...link, archived: true } : link]),
    )
    const page = pageBase.map((link) => pageById.get(link.id)!)
    const pinnedTotal = filtered.filter((link) => link.pinned).length
    return {
      links: page,
      total: filtered.length,
      nextOffset: offset + page.length < filtered.length ? offset + page.length : null,
      pinnedTotal,
      normalTotal: filtered.length - pinnedTotal,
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
