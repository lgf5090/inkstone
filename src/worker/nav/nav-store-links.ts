/** Category and link mutation methods for NavStore. */
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { NAV_LIMITS, normalizeNavTags, semanticUrlKey, type NavCategory, type NavLink, type NavTrashEntry, type NavVisit } from '@shared/nav/model'
import { rowToCategory } from './access'
import { deleteNavLinkArtifacts } from './artifact-cleanup'
import { rowToLink, type NavLinkRow } from './selectors'
import { MAX_BATCH_STATEMENTS, inChunks, isConstraintFailure, sameSet } from './nav-store-support'
import type { NavCategoryInput, NavLinkInput, NavLinkPatch } from './nav-store-support'
import { NavStoreRead } from './nav-store-read'
export abstract class NavStoreLinks extends NavStoreRead {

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
    if (await this.countLinks() >= NAV_LIMITS.importMaxLinks) {
      throw new ApiError(413, 'nav_import_limit', `This account already holds the limit of ${NAV_LIMITS.importMaxLinks} bookmarks`)
    }
    const category = await this.category(input.categoryId)
    if (!category) throw ApiError.badRequest('Category not found')
    const id = input.id ?? newId()
    if (await this.db.prepare('SELECT 1 FROM nav_links WHERE user_id = ?1 AND id = ?2').bind(this.userId, id).first()) throw ApiError.conflict('Link already exists')
    const now = Date.now()
    // The neighbour position is computed inside the INSERT instead of being read first: two tabs creating
    // a link at the same moment otherwise both observe the same MAX and both claim it.
    try {
      await this.db
        .prepare(`INSERT INTO nav_links (id, user_id, title, url, icon, description, category_id, pinned, pinned_order, sort_order, created_at, updated_at, semantic_key)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
          CASE WHEN ?8 = 1 THEN (SELECT COALESCE(MAX(pinned_order), -1) + 1 FROM nav_links WHERE user_id = ?2 AND pinned = 1) ELSE 0 END,
          (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM nav_links WHERE user_id = ?2 AND category_id = ?7),
          ?9, ?9, ?10)`)
        .bind(id, this.userId, input.title, input.url, input.icon, input.description, input.categoryId, input.pinned ? 1 : 0, now, semanticUrlKey(input.url) ?? input.url)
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
    if (patch.url !== undefined) {
      push('url', patch.url)
      push('semantic_key', semanticUrlKey(patch.url) ?? patch.url)
    }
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
      const tags = await this.linkTagsForLink(id)
      return { ...rowToLink(existing), tags }
    }
    if (fields.length || patch.tags !== undefined) {
      push('updated_at', Date.now())
      await this.db.prepare(`UPDATE nav_links SET ${fields.join(', ')} WHERE user_id = ?${args.length + 1} AND id = ?${args.length + 2}`)
        .bind(...args, this.userId, id)
        .run()
    }
    const tags = patch.tags === undefined
      ? await this.linkTagsForLink(id)
      : normalizeNavTags(patch.tags)
    if (patch.tags !== undefined) await this.setLinkTags(id, tags)
    if (patch.url !== undefined) {
      await this.db.prepare('DELETE FROM nav_link_health WHERE user_id = ?1 AND link_id = ?2').bind(this.userId, id).run()
      await deleteNavLinkArtifacts(this.db, this.userId, [id])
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

  async ensureSemanticKeys(): Promise<void> {
    const { results } = await this.db
      .prepare('SELECT id, url FROM nav_links WHERE user_id = ?1 AND semantic_key IS NULL')
      .bind(this.userId)
      .all<{ id: string; url: string }>()
    if (!results.length) return
    const statements = results.map((row) => this.db
      .prepare('UPDATE nav_links SET semantic_key = ?1 WHERE user_id = ?2 AND id = ?3 AND semantic_key IS NULL')
      .bind(semanticUrlKey(row.url) ?? row.url, this.userId, row.id))
    for (const chunk of inChunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
  }

  /** Whether these ids or normalized URL keys already exist, read by key instead of scanning the account. */
  async existingLinkMatches(ids: readonly string[], keys: readonly string[], bySemanticKey: boolean): Promise<{ ids: Set<string>; keys: Set<string> }> {
    if (bySemanticKey) await this.ensureSemanticKeys()
    const matchedIds = new Set<string>()
    for (const chunk of inChunks([...new Set(ids)], 90)) {
      const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
      const { results } = await this.db
        .prepare(`SELECT id FROM nav_links WHERE user_id = ?1 AND id IN (${placeholders})`)
        .bind(this.userId, ...chunk)
        .all<{ id: string }>()
      for (const row of results) matchedIds.add(row.id)
    }
    const column = bySemanticKey ? 'semantic_key' : 'url'
    const matchedKeys = new Set<string>()
    for (const chunk of inChunks([...new Set(keys)], 90)) {
      const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
      const { results } = await this.db
        .prepare(`SELECT DISTINCT ${column} AS key FROM nav_links WHERE user_id = ?1 AND ${column} IN (${placeholders})`)
        .bind(this.userId, ...chunk)
        .all<{ key: string }>()
      for (const row of results) matchedKeys.add(row.key)
    }
    return { ids: matchedIds, keys: matchedKeys }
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

  /** Tags of one bookmark, read by key instead of scanning the tenant's tag table. */
  async linkTagsForLink(id: string): Promise<string[]> {
    const { results } = await this.db
      .prepare('SELECT tag FROM nav_link_tags WHERE user_id = ?1 AND link_id = ?2 ORDER BY tag ASC')
      .bind(this.userId, id)
      .all<{ tag: string }>()
    return results.map((row) => row.tag)
  }

  async deleteLinks(ids: readonly string[]): Promise<{ deleted: number; failed: string[] }> {
    const ownedRows = await this.linksByIds(ids)
    const owned = new Set(ownedRows.map((row) => row.id))
    const valid = ids.filter((id) => owned.has(id))
    if (valid.length) {
      const tagRows: Array<{ link_id: string; tag: string }> = []
      const visits: Record<string, NavVisit> = {}
      for (const chunk of inChunks([...new Set(valid)], 90)) {
        const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
        const [tagResult, visitResult] = await Promise.all([
          this.db.prepare(`SELECT link_id, tag FROM nav_link_tags WHERE user_id = ?1 AND link_id IN (${placeholders}) ORDER BY tag ASC`)
            .bind(this.userId, ...chunk).all<{ link_id: string; tag: string }>(),
          this.db.prepare(`SELECT link_id, last_visited_at, visit_count FROM nav_link_visits WHERE user_id = ?1 AND link_id IN (${placeholders})`)
            .bind(this.userId, ...chunk).all<{ link_id: string; last_visited_at: number; visit_count: number }>(),
        ])
        tagRows.push(...tagResult.results)
        for (const row of visitResult.results) visits[row.link_id] = { lastVisitedAt: row.last_visited_at, visitCount: row.visit_count }
      }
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
}
