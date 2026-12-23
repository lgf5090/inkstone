/** Statistics, export, cleanup, and import methods. */
import { type PromptOptimizerSettings, type PromptOptimizerStats } from '@shared/tools/prompt-optimizer/types'
import { validateVariableName } from '@shared/tools/prompt-optimizer/variables'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import type { RecordRow, TemplateRow, CategoryRow, FavoriteRow, FavoriteVersionRow, VariableRow, ContextRow, SessionRow, AssetRow, EvaluationRow, BackupRow, TagRow } from './prompt-optimizer-store-support'
import { PromptOptimizerStoreWorkspace } from './prompt-optimizer-store-workspace'
export abstract class PromptOptimizerStoreTransfer extends PromptOptimizerStoreWorkspace {

  async stats(): Promise<PromptOptimizerStats> {
    const [historyRecords, favorites, templates, evaluations, assets, backups] = await Promise.all([
      this.count('tools_PromptOptimizer_records'),
      this.count('tools_PromptOptimizer_favorites'),
      this.count('tools_PromptOptimizer_templates'),
      this.count('tools_PromptOptimizer_evaluations'),
      this.count('tools_PromptOptimizer_assets'),
      this.count('tools_PromptOptimizer_backups'),
    ])
    const chains = await this.db
      .prepare(`SELECT COUNT(DISTINCT chain_id) AS total FROM tools_PromptOptimizer_records WHERE user_id = ?`)
      .bind(this.userId)
      .first<{ total: number }>()
    return {
      historyChains: chains?.total ?? 0,
      historyRecords,
      favorites,
      templates,
      evaluations,
      assets,
      backups,
    }
  }

  async exportAll(): Promise<Record<string, unknown>> {
    const [settings, records, templates, categories, favorites, versions, variables, contexts, sessions, evaluations, assets, backups] =
      await Promise.all([
        this.getSettings(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_records WHERE user_id = ?`).bind(this.userId).all<RecordRow>(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_templates WHERE user_id = ?`).bind(this.userId).all<TemplateRow>(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_categories WHERE user_id = ?`).bind(this.userId).all<CategoryRow>(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_favorites WHERE user_id = ?`).bind(this.userId).all<FavoriteRow>(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_favorite_versions WHERE user_id = ?`).bind(this.userId).all<FavoriteVersionRow>(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_variables WHERE user_id = ?`).bind(this.userId).all<VariableRow>(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_contexts WHERE user_id = ?`).bind(this.userId).all<ContextRow>(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_sessions WHERE user_id = ?`).bind(this.userId).all<SessionRow>(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_evaluations WHERE user_id = ?`).bind(this.userId).all<EvaluationRow>(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_assets WHERE user_id = ?`).bind(this.userId).all<AssetRow>(),
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_backups WHERE user_id = ?`).bind(this.userId).all<BackupRow>(),
      ])
    const tags = await this.db
      .prepare(`SELECT favorite_id, tag FROM tools_PromptOptimizer_favorite_tags WHERE user_id = ?`)
      .bind(this.userId)
      .all<TagRow>()
    return {
      format: 'inkstone-prompt-optimizer',
      version: 1,
      exportedAt: Date.now(),
      settings,
      records: records.results ?? [],
      templates: templates.results ?? [],
      categories: categories.results ?? [],
      favorites: favorites.results ?? [],
      favoriteVersions: versions.results ?? [],
      favoriteTags: tags.results ?? [],
      variables: variables.results ?? [],
      contexts: contexts.results ?? [],
      sessions: sessions.results ?? [],
      evaluations: evaluations.results ?? [],
      assets: assets.results ?? [],
      backups: backups.results ?? [],
    }
  }

  async exportScope(scope: 'all' | 'history' | 'favorites', filter: { search?: string; workspace?: string } = {}): Promise<Record<string, unknown>> {
    if (scope === 'all') return await this.exportAll()
    const exportedAt = Date.now()
    if (scope === 'history') {
      const search = filter.search?.trim().toLowerCase() ?? ''
      const clauses = ['user_id = ?']
      const binds: unknown[] = [this.userId]
      if (filter.workspace) {
        clauses.push('workspace = ?')
        binds.push(filter.workspace)
      }
      if (search) {
        clauses.push('(instr(lower(original_prompt), ?) > 0 OR instr(lower(optimized_prompt), ?) > 0 OR instr(lower(iteration_note), ?) > 0)')
        binds.push(search, search, search)
      }
      const where = clauses.join(' AND ')
      const [records, evaluations] = await Promise.all([
        this.db.prepare(`SELECT * FROM tools_PromptOptimizer_records WHERE ${where}`).bind(...binds).all<RecordRow>(),
        this.db
          .prepare(
            `SELECT * FROM tools_PromptOptimizer_evaluations
              WHERE user_id = ? AND record_id IN (SELECT id FROM tools_PromptOptimizer_records WHERE ${where})`,
          )
          .bind(this.userId, ...binds)
          .all<EvaluationRow>(),
      ])
      return {
        format: 'inkstone-prompt-optimizer',
        version: 1,
        exportedAt,
        records: records.results ?? [],
        evaluations: evaluations.results ?? [],
      }
    }
    const [favorites, categories, favoriteTags, favoriteVersions] = await Promise.all([
      this.db.prepare(`SELECT * FROM tools_PromptOptimizer_favorites WHERE user_id = ?`).bind(this.userId).all<FavoriteRow>(),
      this.db.prepare(`SELECT * FROM tools_PromptOptimizer_categories WHERE user_id = ?`).bind(this.userId).all<CategoryRow>(),
      this.db.prepare(`SELECT favorite_id, tag FROM tools_PromptOptimizer_favorite_tags WHERE user_id = ?`).bind(this.userId).all<TagRow>(),
      this.db.prepare(`SELECT * FROM tools_PromptOptimizer_favorite_versions WHERE user_id = ?`).bind(this.userId).all<FavoriteVersionRow>(),
    ])
    return {
      format: 'inkstone-prompt-optimizer',
      version: 1,
      exportedAt,
      favorites: favorites.results ?? [],
      categories: categories.results ?? [],
      favoriteTags: favoriteTags.results ?? [],
      favoriteVersions: favoriteVersions.results ?? [],
    }
  }

  async clearContent(): Promise<void> {
    const tables = [
      'tools_PromptOptimizer_records',
      'tools_PromptOptimizer_templates',
      'tools_PromptOptimizer_categories',
      'tools_PromptOptimizer_favorites',
      'tools_PromptOptimizer_favorite_tags',
      'tools_PromptOptimizer_favorite_versions',
      'tools_PromptOptimizer_variables',
      'tools_PromptOptimizer_contexts',
      'tools_PromptOptimizer_sessions',
      'tools_PromptOptimizer_arena',
      'tools_PromptOptimizer_evaluations',
      'tools_PromptOptimizer_assets',
      'tools_PromptOptimizer_backups',
    ]
    await this.db.batch(tables.map((table) => this.db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(this.userId)))
  }

  async importAll(payload: Record<string, unknown>): Promise<{ imported: Record<string, number> }> {
    const counts: Record<string, number> = {}
    const statements: D1PreparedStatement[] = []
    const rowsOf = (key: string): Record<string, unknown>[] => {
      const value = payload[key]
      return Array.isArray(value) ? (value as Record<string, unknown>[]) : []
    }
    const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback)
    const number = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
    const json = (value: unknown, fallback = '{}') => {
      if (typeof value === 'string') {
        try {
          JSON.parse(value)
        } catch {
          throw ApiError.badRequest('An imported JSON field is malformed')
        }
        return value
      }
      return JSON.stringify(value ?? JSON.parse(fallback))
    }

    const settings = payload.settings as Record<string, unknown> | undefined
    if (settings && typeof settings === 'object') {
      const current = await this.getSettings()
      const next: PromptOptimizerSettings = {
        ...current,
        defaultTextModelId: text(settings.defaultTextModelId),
        evaluationModelId: text(settings.evaluationModelId),
        imageRecognitionModelId: text(settings.imageRecognitionModelId),
        imageModelId: text(settings.imageModelId),
        builtinTemplateLanguage: settings.builtinTemplateLanguage === 'en' ? 'en' : 'zh',
        templateSelection: (settings.templateSelection as Record<string, string>) ?? {},
        workspaceModelSelection: (settings.workspaceModelSelection as Record<string, string>) ?? {},
        historyRetentionDays: number(settings.historyRetentionDays),
        autosaveDrafts: settings.autosaveDrafts !== false,
        testGroupDefault: number(settings.testGroupDefault, 2),
        updatedAt: Date.now(),
      }
      statements.push(this.db.prepare(
        `INSERT INTO tools_PromptOptimizer_settings
           (user_id, default_text_model_id, evaluation_model_id, image_recognition_model_id, image_model_id,
            builtin_template_language, template_selection, workspace_model_selection, history_retention_days,
            autosave_drafts, test_group_default, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           default_text_model_id = excluded.default_text_model_id,
           evaluation_model_id = excluded.evaluation_model_id,
           image_recognition_model_id = excluded.image_recognition_model_id,
           image_model_id = excluded.image_model_id,
           builtin_template_language = excluded.builtin_template_language,
           template_selection = excluded.template_selection,
           workspace_model_selection = excluded.workspace_model_selection,
           history_retention_days = excluded.history_retention_days,
           autosave_drafts = excluded.autosave_drafts,
           test_group_default = excluded.test_group_default,
           updated_at = excluded.updated_at`,
      ).bind(
        this.userId,
        next.defaultTextModelId,
        next.evaluationModelId,
        next.imageRecognitionModelId,
        next.imageModelId,
        next.builtinTemplateLanguage,
        JSON.stringify(next.templateSelection),
        JSON.stringify(next.workspaceModelSelection),
        next.historyRetentionDays,
        next.autosaveDrafts ? 1 : 0,
        next.testGroupDefault,
        next.updatedAt,
      ))
      counts.settings = 1
    }

    for (const row of rowsOf('records')) {
      statements.push(this.db
        .prepare(
          `INSERT OR REPLACE INTO tools_PromptOptimizer_records
             (id, user_id, chain_id, version, previous_id, record_type, workspace, original_prompt,
              optimized_prompt, reasoning, model_id, model_label, template_id, iteration_note, metadata, source, label, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          text(row.id) || newId(),
          this.userId,
          text(row.chain_id) || text(row.chainId) || newId(),
          number(row.version, 1),
          text(row.previous_id) || text(row.previousId) || null,
          text(row.record_type) || text(row.recordType, 'optimize'),
          text(row.workspace, 'basic_system'),
          text(row.original_prompt) || text(row.originalPrompt),
          text(row.optimized_prompt) || text(row.optimizedPrompt),
          text(row.reasoning),
          text(row.model_id) || text(row.modelId),
          text(row.model_label) || text(row.modelLabel),
          text(row.template_id) || text(row.templateId),
          text(row.iteration_note) || text(row.iterationNote),
          json(row.metadata, '{}'),
          text(row.source),
          text(row.label),
          number(row.created_at) || number(row.createdAt),
        ))
      counts.records = (counts.records ?? 0) + 1
    }

    for (const row of rowsOf('templates')) {
      statements.push(this.db
        .prepare(
          `INSERT OR REPLACE INTO tools_PromptOptimizer_templates
             (id, user_id, name, content, template_type, language, description, version, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          text(row.id) || newId(),
          this.userId,
          text(row.name, 'Template'),
          json(row.content, '""'),
          text(row.template_type) || 'optimize',
          text(row.language),
          text(row.description),
          text(row.version, '1.0.0'),
          number(row.created_at) || Date.now(),
          number(row.updated_at) || Date.now(),
        ))
      counts.templates = (counts.templates ?? 0) + 1
    }

    for (const row of rowsOf('categories')) {
      statements.push(this.db
        .prepare(
          `INSERT OR REPLACE INTO tools_PromptOptimizer_categories
             (id, user_id, name, description, parent_id, color, sort_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          text(row.id) || newId(),
          this.userId,
          text(row.name, 'Category'),
          text(row.description),
          text(row.parent_id) || null,
          text(row.color),
          number(row.sort_order),
          number(row.created_at) || Date.now(),
        ))
      counts.categories = (counts.categories ?? 0) + 1
    }

    for (const row of rowsOf('favorites')) {
      statements.push(this.db
        .prepare(
          `INSERT OR REPLACE INTO tools_PromptOptimizer_favorites
             (id, user_id, title, content, description, function_mode, optimization_mode, image_sub_mode,
              category_id, use_count, metadata, examples, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          text(row.id) || newId(),
          this.userId,
          text(row.title, 'Favorite'),
          text(row.content),
          text(row.description),
          text(row.function_mode, 'basic'),
          text(row.optimization_mode),
          text(row.image_sub_mode),
          text(row.category_id) || null,
          number(row.use_count),
          json(row.metadata, '{}'),
          json(row.examples, '[]'),
          number(row.created_at) || Date.now(),
          number(row.updated_at) || Date.now(),
        ))
      counts.favorites = (counts.favorites ?? 0) + 1
    }

    for (const row of rowsOf('favoriteTags')) {
      statements.push(this.db
        .prepare(`INSERT OR REPLACE INTO tools_PromptOptimizer_favorite_tags (user_id, favorite_id, tag, created_at) VALUES (?, ?, ?, ?)`)
        .bind(this.userId, text(row.favorite_id), text(row.tag), number(row.created_at) || Date.now()))
      counts.favoriteTags = (counts.favoriteTags ?? 0) + 1
    }

    for (const row of rowsOf('favoriteVersions')) {
      statements.push(this.db
        .prepare(
          `INSERT OR REPLACE INTO tools_PromptOptimizer_favorite_versions
             (id, user_id, favorite_id, version, title, content, description, metadata, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          text(row.id) || newId(),
          this.userId,
          text(row.favorite_id),
          number(row.version, 1),
          text(row.title),
          text(row.content),
          text(row.description),
          json(row.metadata, '{}'),
          number(row.created_at) || Date.now(),
        ))
      counts.favoriteVersions = (counts.favoriteVersions ?? 0) + 1
    }

    for (const row of rowsOf('variables')) {
      const name = text(row.name)
      if (validateVariableName(name) !== null) throw ApiError.badRequest('An imported variable name is invalid or reserved')
      statements.push(this.db
        .prepare(
          `INSERT OR REPLACE INTO tools_PromptOptimizer_variables (user_id, name, value, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          this.userId,
          name,
          text(row.value),
          text(row.description),
          number(row.created_at) || Date.now(),
          number(row.updated_at) || Date.now(),
        ))
      counts.variables = (counts.variables ?? 0) + 1
    }

    for (const row of rowsOf('contexts')) {
      statements.push(this.db
        .prepare(
          `INSERT OR REPLACE INTO tools_PromptOptimizer_contexts
             (id, user_id, title, mode, messages, variables, tools, tags, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          text(row.id) || newId(),
          this.userId,
          text(row.title, 'Context'),
          text(row.mode, 'system'),
          json(row.messages, '[]'),
          json(row.variables, '{}'),
          json(row.tools, '[]'),
          json(row.tags, '[]'),
          text(row.description),
          number(row.created_at) || Date.now(),
          number(row.updated_at) || Date.now(),
        ))
      counts.contexts = (counts.contexts ?? 0) + 1
    }

    for (const row of rowsOf('sessions')) {
      statements.push(this.db
        .prepare(
          `INSERT OR REPLACE INTO tools_PromptOptimizer_sessions (user_id, workspace, rev, state, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(this.userId, text(row.workspace), number(row.rev, 1), json(row.state, '{}'), number(row.updated_at) || Date.now()))
      counts.sessions = (counts.sessions ?? 0) + 1
    }

    for (const row of rowsOf('evaluations')) {
      statements.push(this.db
        .prepare(
          `INSERT OR REPLACE INTO tools_PromptOptimizer_evaluations
             (id, user_id, workspace, evaluation_type, score, verdict, payload, record_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          text(row.id) || newId(),
          this.userId,
          text(row.workspace),
          text(row.evaluation_type, 'result'),
          typeof row.score === 'number' ? row.score : null,
          text(row.verdict),
          json(row.payload, '{}'),
          text(row.record_id),
          number(row.created_at) || Date.now(),
        ))
      counts.evaluations = (counts.evaluations ?? 0) + 1
    }

    // One D1 batch is one transaction: a rejected row rolls the whole restore back instead of leaving
    // a half-imported account behind.
    if (statements.length) await this.db.batch(statements)
    return { imported: counts }
  }
}
