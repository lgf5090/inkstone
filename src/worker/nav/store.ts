import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { normalizeLinkUrl, normalizeNavTags, semanticUrlKey, type NavBackup, type NavImportCategory, type NavImportLink, type NavLink, type NavTrashEntry } from '@shared/nav/model'
import { acquireNavWriteLease } from './lease'
import { deleteAllNavArtifacts, deleteNavLinkArtifacts } from './artifact-cleanup'
import { type NavLinkRow } from './selectors'
import { MAX_BATCH_STATEMENTS, inChunks } from './nav-store-support'

import { NavStoreLinks } from './nav-store-links'

export class NavStore extends NavStoreLinks {

  parseTrash(row: { link_id: string; payload: string; deleted_at: number }): NavTrashEntry | null {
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
    await this.db.prepare(`INSERT INTO nav_links (id, user_id, title, url, icon, description, category_id, pinned, pinned_order, sort_order, created_at, updated_at, semantic_key)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
      ON CONFLICT(user_id, id) DO UPDATE SET title = excluded.title, url = excluded.url, icon = excluded.icon, description = excluded.description, category_id = excluded.category_id, pinned = excluded.pinned, pinned_order = excluded.pinned_order, sort_order = excluded.sort_order, updated_at = excluded.updated_at, semantic_key = excluded.semantic_key`)
      .bind(link.id, this.userId, link.title, link.url, link.icon, link.description, link.categoryId, link.pinned ? 1 : 0, link.pinnedOrder, link.sortOrder, link.createdAt, Date.now(), semanticUrlKey(link.url) ?? link.url)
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
    await deleteNavLinkArtifacts(this.db, this.userId, [id])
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
    const target = new Set(normalized)
    const existing = new Map<string, Set<string>>()
    for (const chunk of inChunks([...new Set(valid)], 90)) {
      const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
      const { results } = await this.db
        .prepare(`SELECT link_id, tag FROM nav_link_tags WHERE user_id = ?1 AND link_id IN (${placeholders})`)
        .bind(this.userId, ...chunk)
        .all<{ link_id: string; tag: string }>()
      for (const row of results) {
        const set = existing.get(row.link_id) ?? new Set<string>()
        set.add(row.tag)
        existing.set(row.link_id, set)
      }
    }
    const now = Date.now()
    const statements: D1PreparedStatement[] = []
    for (const id of valid) {
      const current = existing.get(id) ?? new Set<string>()
      const added = normalized.filter((tag) => !current.has(tag))
      const removed = [...current].filter((tag) => !target.has(tag))
      if (!added.length && !removed.length) continue
      statements.push(this.db.prepare('UPDATE nav_links SET updated_at = ?1 WHERE user_id = ?2 AND id = ?3').bind(now, this.userId, id))
      for (const chunk of inChunks(removed, 80)) {
        const placeholders = chunk.map((_, index) => `?${index + 3}`).join(', ')
        statements.push(this.db
          .prepare(`DELETE FROM nav_link_tags WHERE user_id = ?1 AND link_id = ?2 AND tag IN (${placeholders})`)
          .bind(this.userId, id, ...chunk))
      }
      for (const chunk of inChunks(added, 30)) {
        const values = chunk.map((_, index) => `(?${index * 3 + 1}, ?${index * 3 + 2}, ?${index * 3 + 3})`).join(', ')
        statements.push(this.db
          .prepare(`INSERT INTO nav_link_tags (user_id, link_id, tag) VALUES ${values}`)
          .bind(...chunk.flatMap((tag) => [this.userId, id, tag])))
      }
    }
    for (const chunk of inChunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
    return { tagged: valid, failed: ids.filter((id) => !owned.has(id)) }
  }

  async rewriteLinks(ids: readonly string[], template: string): Promise<{ updated: { id: string; url: string }[]; failed: { id: string; error: string }[] }> {
    const rows = new Map((await this.linksByIds(ids)).map((row) => [row.id, row]))
    const updated: { id: string; url: string }[] = []
    const failed: { id: string; error: string }[] = []
    const planned = new Map<string, string>()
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
      planned.set(id, normalized)
      updated.push({ id, url: normalized })
    }
    const entries = [...planned.entries()]
    for (const chunk of inChunks(entries, 24)) {
      const cases = chunk.map((_, index) => `WHEN ?${index * 3 + 1} THEN ?${index * 3 + 2}`).join(' ')
      const keyCases = chunk.map((_, index) => `WHEN ?${index * 3 + 1} THEN ?${index * 3 + 3}`).join(' ')
      const updatedAtParam = chunk.length * 3 + 1
      const userParam = chunk.length * 3 + 2
      const ids = chunk.map((_, index) => `?${userParam + index + 1}`).join(', ')
      await this.db
        .prepare(`UPDATE nav_links SET url = CASE id ${cases} ELSE url END, semantic_key = CASE id ${keyCases} ELSE semantic_key END, updated_at = ?${updatedAtParam} WHERE user_id = ?${userParam} AND id IN (${ids}) RETURNING id, url`)
        .bind(...chunk.flatMap(([id, url]) => [id, url, semanticUrlKey(url) ?? url]), now, this.userId, ...chunk.map(([id]) => id))
        .all<{ id: string; url: string }>()
    }
    return { updated, failed }
  }

  async findDuplicateLink(rawUrl: string, hiddenCategoryIds?: ReadonlySet<string>): Promise<{ id: string; title: string; url: string } | null> {
    const key = semanticUrlKey(rawUrl)
    if (!key) return null
    await this.ensureSemanticKeys()
    const { results } = await this.db
      .prepare('SELECT id, title, url, category_id FROM nav_links WHERE user_id = ?1 AND semantic_key = ?2 ORDER BY created_at ASC, id ASC')
      .bind(this.userId, key)
      .all<{ id: string; title: string; url: string; category_id: string }>()
    for (const row of results) {
      if (hiddenCategoryIds?.has(row.category_id)) continue
      if ((semanticUrlKey(row.url) ?? row.url) === key) return { id: row.id, title: row.title, url: row.url }
    }
    return null
  }

  /**
   * The "categories nest only one level" rule, checked against the tree as it will stand after the upsert.
   *
   * `createCategory` refuses a third level per request, but the bulk upsert writes `parent_id` straight
   * through, and the lock's visibility rule walks a bounded number of parent hops. A three-level branch
   * would therefore leave the deepest folder's links readable behind a locked root, so both bulk entry
   * points have to be held to the same shape as the single-item one.
   */
  async assertTwoLevelTree(incoming: readonly NavImportCategory[]): Promise<void> {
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
    const existingUrls = new Set(skipExisting
      ? (await this.existingLinkMatches(
        [],
        links.map((link) => semanticDedup ? semanticUrlKey(link.url) ?? link.url : link.url),
        semanticDedup,
      )).keys
      : [])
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
        .prepare(`INSERT INTO nav_links (id, user_id, title, url, icon, description, category_id, pinned, pinned_order, sort_order, created_at, updated_at, semantic_key)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
          ON CONFLICT(user_id, id) DO UPDATE SET title = excluded.title, url = excluded.url, icon = excluded.icon, description = excluded.description, category_id = excluded.category_id, pinned = excluded.pinned, pinned_order = excluded.pinned_order, sort_order = excluded.sort_order, updated_at = excluded.updated_at, semantic_key = excluded.semantic_key`)
        .bind(link.id, this.userId, link.title, link.url, link.icon, link.description, link.categoryId, link.pinned ? 1 : 0, link.pinnedOrder, link.sortOrder, link.createdAt, now, semanticUrlKey(link.url) ?? link.url)))
    }
    for (const chunk of inChunks(keep.map((link) => link.id), 90)) {
      const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
      await this.db.batch([
        this.db.prepare(`DELETE FROM nav_link_tags WHERE user_id = ?1 AND link_id IN (${placeholders})`).bind(this.userId, ...chunk),
        this.db.prepare(`DELETE FROM nav_link_health WHERE user_id = ?1 AND link_id IN (${placeholders})`).bind(this.userId, ...chunk),
      ])
      await deleteNavLinkArtifacts(this.db, this.userId, chunk)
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
    const release = await acquireNavWriteLease(
      this.db,
      this.userId,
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

  async restoreSnapshot(backup: NavBackup): Promise<{ restoredLinks: number; restoredCategories: number; restoredVisits: number; unlockedCategoryNames: string[] }> {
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
    await deleteAllNavArtifacts(this.db, this.userId)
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
