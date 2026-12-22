/** Favorite, version, and statistics methods. */
import { PROMPT_OPTIMIZER_LIMITS, type FavoritePrompt, type FavoriteStats, type FavoriteVersion } from '@shared/tools/prompt-optimizer/types'
import type { FavoriteInput } from '@shared/tools/prompt-optimizer/schemas'
import { newId } from '../../lib/id'
import { parseJson, favoriteOf } from './prompt-optimizer-store-support'
import type { FavoriteRow, FavoriteVersionRow } from './prompt-optimizer-store-support'
import { PromptOptimizerStoreTemplates } from './prompt-optimizer-store-templates'
export abstract class PromptOptimizerStoreFavorites extends PromptOptimizerStoreTemplates {

  async listFavorites(options: { search?: string; categoryId?: string; tag?: string; limit?: number; offset?: number } = {}): Promise<FavoritePrompt[]> {
    const conditions = ['f.user_id = ?']
    const params: string[] = [this.userId]
    if (options.categoryId) {
      conditions.push('f.category_id = ?')
      params.push(options.categoryId)
    }
    if (options.tag) {
      conditions.push(`EXISTS (SELECT 1 FROM tools_PromptOptimizer_favorite_tags t
        WHERE t.user_id = f.user_id AND t.favorite_id = f.id AND t.tag = ?)`)
      params.push(options.tag)
    }
    const search = options.search?.trim().toLowerCase() ?? ''
    if (search) {
      const pattern = `%${search}%`
      conditions.push(`(lower(f.title) LIKE ? OR lower(f.content) LIKE ? OR lower(f.description) LIKE ?
        OR EXISTS (SELECT 1 FROM tools_PromptOptimizer_favorite_tags s
          WHERE s.user_id = f.user_id AND s.favorite_id = f.id AND lower(s.tag) LIKE ?))`)
      params.push(pattern, pattern, pattern, pattern)
    }
    const limit = options.limit ?? PROMPT_OPTIMIZER_LIMITS.favoritesPageSize * 4
    const offset = Math.max(0, options.offset ?? 0)
    const rows = await this.db
      .prepare(
        `SELECT * FROM tools_PromptOptimizer_favorites f
          WHERE ${conditions.join(' AND ')}
          ORDER BY f.updated_at DESC
          LIMIT ? OFFSET ?`,
      )
      .bind(...params, limit, offset)
      .all<FavoriteRow>()
    const items = rows.results ?? []
    const tags = await this.tagsFor(items.map((row) => row.id))
    return items.map((row) => favoriteOf(row, tags.get(row.id) ?? []))
  }

  async getFavorite(id: string): Promise<FavoritePrompt | null> {
    const row = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_favorites WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<FavoriteRow>()
    if (!row) return null
    return favoriteOf(row, (await this.tagsFor([id])).get(id) ?? [])
  }

  async saveFavorite(input: FavoriteInput, id?: string): Promise<FavoritePrompt> {
    const favoriteId = id ?? newId()
    const existing = await this.getFavorite(favoriteId)
    const now = Date.now()
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_favorites
           (id, user_id, title, content, description, function_mode, optimization_mode, image_sub_mode,
            category_id, use_count, metadata, examples, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
           title = excluded.title,
           content = excluded.content,
           description = excluded.description,
           function_mode = excluded.function_mode,
           optimization_mode = excluded.optimization_mode,
           image_sub_mode = excluded.image_sub_mode,
           category_id = excluded.category_id,
           metadata = excluded.metadata,
           examples = excluded.examples,
           updated_at = excluded.updated_at`,
      )
      .bind(
        favoriteId,
        this.userId,
        input.title,
        input.content,
        input.description,
        input.functionMode,
        input.optimizationMode ?? '',
        input.imageSubMode ?? '',
        input.categoryId ?? null,
        existing?.useCount ?? 0,
        JSON.stringify(input.metadata),
        JSON.stringify(input.examples ?? []),
        existing?.createdAt ?? now,
        now,
      )
      .run()
    if (existing && existing.content !== input.content) {
      await this.addFavoriteVersion(existing, (await this.countFavoriteVersions(favoriteId)) + 1)
    }
    await this.replaceTags(favoriteId, input.tags)
    for (const version of input.versions ?? []) {
      await this.db
        .prepare(
          `INSERT OR REPLACE INTO tools_PromptOptimizer_favorite_versions
             (id, user_id, favorite_id, version, title, content, description, metadata, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          version.id || newId(),
          this.userId,
          favoriteId,
          version.version,
          version.title,
          version.content,
          version.description,
          JSON.stringify(version.metadata),
          version.createdAt,
        )
        .run()
    }
    return (await this.getFavorite(favoriteId))!
  }

  async replaceTags(favoriteId: string, tags: string[]): Promise<void> {
    await this.db
      .prepare(`DELETE FROM tools_PromptOptimizer_favorite_tags WHERE user_id = ? AND favorite_id = ?`)
      .bind(this.userId, favoriteId)
      .run()
    for (const tag of [...new Set(tags.map((value) => value.trim()).filter(Boolean))]) {
      await this.db
        .prepare(
          `INSERT INTO tools_PromptOptimizer_favorite_tags (user_id, favorite_id, tag, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(this.userId, favoriteId, tag, Date.now())
        .run()
    }
  }

  async deleteFavorite(id: string): Promise<void> {
    await this.db.prepare(`DELETE FROM tools_PromptOptimizer_favorites WHERE user_id = ? AND id = ?`).bind(this.userId, id).run()
    await this.db.prepare(`DELETE FROM tools_PromptOptimizer_favorite_tags WHERE user_id = ? AND favorite_id = ?`).bind(this.userId, id).run()
    await this.db.prepare(`DELETE FROM tools_PromptOptimizer_favorite_versions WHERE user_id = ? AND favorite_id = ?`).bind(this.userId, id).run()
  }

  async touchFavorite(id: string): Promise<void> {
    await this.db
      .prepare(
        `UPDATE tools_PromptOptimizer_favorites
            SET use_count = use_count + 1, updated_at = updated_at
          WHERE user_id = ? AND id = ?`,
      )
      .bind(this.userId, id)
      .run()
  }

  async countFavoriteVersions(favoriteId: string): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS total FROM tools_PromptOptimizer_favorite_versions
          WHERE user_id = ? AND favorite_id = ?`,
      )
      .bind(this.userId, favoriteId)
      .first<{ total: number }>()
    return row?.total ?? 0
  }

  async addFavoriteVersion(favorite: FavoritePrompt, version: number): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_favorite_versions
           (id, user_id, favorite_id, version, title, content, description, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newId(),
        this.userId,
        favorite.id,
        version,
        favorite.title,
        favorite.content,
        favorite.description,
        JSON.stringify(favorite.metadata),
        Date.now(),
      )
      .run()
  }

  async favoriteStats(): Promise<FavoriteStats> {
    const totalRow = await this.db
      .prepare(`SELECT COUNT(*) AS total FROM tools_PromptOptimizer_favorites WHERE user_id = ?`)
      .bind(this.userId)
      .first<{ total: number }>()
    const tags = await this.db
      .prepare(
        `SELECT tag, COUNT(*) AS total FROM tools_PromptOptimizer_favorite_tags
          WHERE user_id = ? GROUP BY tag ORDER BY total DESC, tag ASC LIMIT 50`,
      )
      .bind(this.userId)
      .all<{ tag: string; total: number }>()
    const categories = await this.db
      .prepare(
        `SELECT c.id AS id, c.name AS name, COUNT(f.id) AS total
           FROM tools_PromptOptimizer_categories c
           LEFT JOIN tools_PromptOptimizer_favorites f
             ON f.user_id = c.user_id AND f.category_id = c.id
          WHERE c.user_id = ?
          GROUP BY c.id, c.name ORDER BY total DESC, c.name ASC`,
      )
      .bind(this.userId)
      .all<{ id: string; name: string; total: number }>()
    return {
      total: totalRow?.total ?? 0,
      tags: (tags.results ?? []).map((row) => ({ tag: row.tag, count: row.total })),
      categories: (categories.results ?? []).map((row) => ({ id: row.id, name: row.name, count: row.total })),
    }
  }

  async listFavoriteVersions(favoriteId: string): Promise<FavoriteVersion[]> {
    const rows = await this.db
      .prepare(
        `SELECT * FROM tools_PromptOptimizer_favorite_versions
          WHERE user_id = ? AND favorite_id = ? ORDER BY version DESC`,
      )
      .bind(this.userId, favoriteId)
      .all<FavoriteVersionRow>()
    return (rows.results ?? []).map((row) => ({
      id: row.id,
      favoriteId: row.favorite_id,
      version: row.version,
      title: row.title,
      content: row.content,
      description: row.description,
      metadata: parseJson(row.metadata, {}),
      createdAt: row.created_at,
    }))
  }
}
