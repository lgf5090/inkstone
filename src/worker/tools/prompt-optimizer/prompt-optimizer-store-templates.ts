/** Template, category, and tag methods. */
import { type FavoriteCategory, type PromptTemplate } from '@shared/tools/prompt-optimizer/types'
import type { CategoryInput } from '@shared/tools/prompt-optimizer/schemas'
import { newId } from '../../lib/id'
import { parseJson, categoryOf } from './prompt-optimizer-store-support'
import type { TemplateRow, CategoryRow, TagRow } from './prompt-optimizer-store-support'
import { PromptOptimizerStoreSettings } from './prompt-optimizer-store-settings'
export abstract class PromptOptimizerStoreTemplates extends PromptOptimizerStoreSettings {

  async listTemplates(): Promise<PromptTemplate[]> {
    const rows = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_templates WHERE user_id = ? ORDER BY updated_at DESC`)
      .bind(this.userId)
      .all<TemplateRow>()
    return (rows.results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      content: parseJson(row.content, ''),
      metadata: {
        version: row.version,
        lastModified: row.updated_at,
        description: row.description,
        templateType: row.template_type as PromptTemplate['metadata']['templateType'],
        language: row.language === 'en' ? 'en' : row.language === 'zh' ? 'zh' : undefined,
      },
      isBuiltin: false,
      userId: this.userId,
    }))
  }

  async getTemplate(id: string): Promise<PromptTemplate | null> {
    const row = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_templates WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<TemplateRow>()
    if (!row) return null
    return {
      id: row.id,
      name: row.name,
      content: parseJson(row.content, ''),
      metadata: {
        version: row.version,
        lastModified: row.updated_at,
        description: row.description,
        templateType: row.template_type as PromptTemplate['metadata']['templateType'],
        language: row.language === 'en' ? 'en' : row.language === 'zh' ? 'zh' : undefined,
      },
      isBuiltin: false,
      userId: this.userId,
    }
  }

  async saveTemplate(template: PromptTemplate): Promise<PromptTemplate> {
    const existing = await this.getTemplate(template.id)
    const now = Date.now()
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_templates
           (id, user_id, name, content, template_type, language, description, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
           name = excluded.name,
           content = excluded.content,
           template_type = excluded.template_type,
           language = excluded.language,
           description = excluded.description,
           version = excluded.version,
           updated_at = excluded.updated_at`,
      )
      .bind(
        template.id,
        this.userId,
        template.name,
        JSON.stringify(template.content),
        template.metadata.templateType,
        template.metadata.language ?? '',
        template.metadata.description ?? '',
        template.metadata.version || '1.0.0',
        existing?.metadata.lastModified ?? now,
        now,
      )
      .run()
    return (await this.getTemplate(template.id))!
  }

  async deleteTemplate(id: string): Promise<void> {
    await this.db
      .prepare(`DELETE FROM tools_PromptOptimizer_templates WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .run()
  }

  async listCategories(): Promise<FavoriteCategory[]> {
    const rows = await this.db
      .prepare(
        `SELECT * FROM tools_PromptOptimizer_categories
          WHERE user_id = ? ORDER BY sort_order ASC, created_at ASC`,
      )
      .bind(this.userId)
      .all<CategoryRow>()
    return (rows.results ?? []).map(categoryOf)
  }

  async saveCategory(input: CategoryInput, id?: string): Promise<FavoriteCategory> {
    const categoryId = id ?? newId()
    const existing = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_categories WHERE user_id = ? AND id = ?`)
      .bind(this.userId, categoryId)
      .first<CategoryRow>()
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_categories
           (id, user_id, name, description, parent_id, color, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           parent_id = excluded.parent_id,
           color = excluded.color,
           sort_order = excluded.sort_order`,
      )
      .bind(
        categoryId,
        this.userId,
        input.name,
        input.description,
        input.parentId ?? null,
        input.color,
        input.sortOrder,
        existing?.created_at ?? Date.now(),
      )
      .run()
    return categoryOf((await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_categories WHERE user_id = ? AND id = ?`)
      .bind(this.userId, categoryId)
      .first<CategoryRow>())!)
  }

  async deleteCategory(id: string): Promise<void> {
    await this.db
      .prepare(`DELETE FROM tools_PromptOptimizer_categories WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .run()
    await this.db
      .prepare(
        `UPDATE tools_PromptOptimizer_favorites SET category_id = NULL WHERE user_id = ? AND category_id = ?`,
      )
      .bind(this.userId, id)
      .run()
  }

  async tagsFor(favoriteIds: string[]): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>()
    if (!favoriteIds.length) return map
    const placeholders = favoriteIds.map(() => '?').join(',')
    const rows = await this.db
      .prepare(
        `SELECT favorite_id, tag FROM tools_PromptOptimizer_favorite_tags
          WHERE user_id = ? AND favorite_id IN (${placeholders}) ORDER BY tag ASC`,
      )
      .bind(this.userId, ...favoriteIds)
      .all<TagRow>()
    for (const row of rows.results ?? []) {
      const list = map.get(row.favorite_id)
      if (list) list.push(row.tag)
      else map.set(row.favorite_id, [row.tag])
    }
    return map
  }
}
