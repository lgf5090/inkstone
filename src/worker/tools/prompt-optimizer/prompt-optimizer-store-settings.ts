/** Settings, history chain, and record methods. */
import { DEFAULT_SETTINGS, PROMPT_OPTIMIZER_LIMITS, type PromptOptimizerSettings, type PromptRecord, type PromptRecordChain, type RecordType, type Workspace } from '@shared/tools/prompt-optimizer/types'
import type { SettingsPatch } from '@shared/tools/prompt-optimizer/schemas'
import { newId } from '../../lib/id'
import { parseJson, recordOf } from './prompt-optimizer-store-support'
import type { SettingsRow, RecordRow } from './prompt-optimizer-store-support'
import { PromptOptimizerStoreBase } from './prompt-optimizer-store-base'
export abstract class PromptOptimizerStoreSettings extends PromptOptimizerStoreBase {

  async count(table: string): Promise<number> {
    const row = await this.db
      .prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE user_id = ?`)
      .bind(this.userId)
      .first<{ total: number }>()
    return row?.total ?? 0
  }

  async getSettings(): Promise<PromptOptimizerSettings> {
    const row = await this.db
      .prepare(
        `SELECT default_text_model_id, evaluation_model_id, image_recognition_model_id, image_model_id,
                builtin_template_language, template_selection, workspace_model_selection,
                history_retention_days, autosave_drafts, test_group_default, updated_at
           FROM tools_PromptOptimizer_settings WHERE user_id = ?`,
      )
      .bind(this.userId)
      .first<SettingsRow>()
    if (!row) return { ...DEFAULT_SETTINGS }
    return {
      defaultTextModelId: row.default_text_model_id,
      evaluationModelId: row.evaluation_model_id,
      imageRecognitionModelId: row.image_recognition_model_id,
      imageModelId: row.image_model_id,
      builtinTemplateLanguage: row.builtin_template_language === 'en' ? 'en' : 'zh',
      templateSelection: parseJson(row.template_selection, {}),
      workspaceModelSelection: parseJson(row.workspace_model_selection, {}),
      historyRetentionDays: row.history_retention_days,
      autosaveDrafts: row.autosave_drafts === 1,
      testGroupDefault: row.test_group_default,
      updatedAt: row.updated_at,
    }
  }

  async saveSettings(patch: SettingsPatch): Promise<PromptOptimizerSettings> {
    const current = await this.getSettings()
    const next: PromptOptimizerSettings = { ...current, ...patch, updatedAt: Date.now() }
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_settings
           (user_id, default_text_model_id, evaluation_model_id, image_recognition_model_id, image_model_id,
            builtin_template_language, template_selection,
            workspace_model_selection, history_retention_days, autosave_drafts, test_group_default, updated_at)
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
      )
      .bind(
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
      )
      .run()
    return next
  }

  async createRecord(input: {
    chainId: string
    recordType: RecordType
    workspace: Workspace
    originalPrompt: string
    optimizedPrompt: string
    reasoning?: string
    modelId?: string
    modelLabel?: string
    templateId?: string
    iterationNote?: string
    metadata?: Record<string, unknown>
    source?: string
    label?: string
  }): Promise<PromptRecord> {
    const previous = await this.db
      .prepare(
        `SELECT id, version FROM tools_PromptOptimizer_records
          WHERE user_id = ? AND chain_id = ? ORDER BY version DESC LIMIT 1`,
      )
      .bind(this.userId, input.chainId)
      .first<{ id: string; version: number }>()
    const record: PromptRecord = {
      id: newId(),
      chainId: input.chainId,
      version: (previous?.version ?? 0) + 1,
      previousId: previous?.id ?? null,
      recordType: input.recordType,
      workspace: input.workspace,
      originalPrompt: input.originalPrompt,
      optimizedPrompt: input.optimizedPrompt,
      reasoning: input.reasoning ?? '',
      modelId: input.modelId ?? '',
      modelLabel: input.modelLabel ?? '',
      templateId: input.templateId ?? '',
      iterationNote: input.iterationNote ?? '',
      metadata: input.metadata ?? {},
      source: input.source ?? '',
      label: input.label ?? '',
      createdAt: Date.now(),
    }
    await this.insertRecord(record)
    return record
  }

  async insertRecord(record: PromptRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_records
           (id, user_id, chain_id, version, previous_id, record_type, workspace, original_prompt,
            optimized_prompt, reasoning, model_id, model_label, template_id, iteration_note, metadata, source, label, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.id,
        this.userId,
        record.chainId,
        record.version,
        record.previousId,
        record.recordType,
        record.workspace,
        record.originalPrompt,
        record.optimizedPrompt,
        record.reasoning,
        record.modelId,
        record.modelLabel,
        record.templateId,
        record.iterationNote,
        JSON.stringify(record.metadata),
        record.source ?? '',
        record.label ?? '',
        record.createdAt,
      )
      .run()
  }

  async listChains(options: { search?: string; workspace?: string; limit?: number; offset?: number } = {}): Promise<PromptRecordChain[]> {
    const limit = Math.min(options.limit ?? PROMPT_OPTIMIZER_LIMITS.historyMaxChains, PROMPT_OPTIMIZER_LIMITS.historyMaxChains)
    const offset = Math.max(0, options.offset ?? 0)
    const conditions = ['r.user_id = ?']
    const params: (string | number)[] = [this.userId]
    if (options.workspace) {
      conditions.push(`EXISTS (SELECT 1 FROM tools_PromptOptimizer_records w
        WHERE w.user_id = r.user_id AND w.chain_id = r.chain_id AND w.workspace = ?)`)
      params.push(options.workspace)
    }
    const search = options.search?.trim().toLowerCase() ?? ''
    if (search) {
      const pattern = `%${search}%`
      conditions.push(`EXISTS (SELECT 1 FROM tools_PromptOptimizer_records s
        WHERE s.user_id = r.user_id AND s.chain_id = r.chain_id
          AND (lower(s.original_prompt) LIKE ? OR lower(s.optimized_prompt) LIKE ? OR lower(s.iteration_note) LIKE ?))`)
      params.push(pattern, pattern, pattern)
    }
    const chainRows = await this.db
      .prepare(
        `SELECT r.chain_id AS chain_id, MAX(r.created_at) AS last_at
           FROM tools_PromptOptimizer_records r
          WHERE ${conditions.join(' AND ')}
          GROUP BY r.chain_id
          ORDER BY last_at DESC
          LIMIT ? OFFSET ?`,
      )
      .bind(...params, limit, offset)
      .all<{ chain_id: string; last_at: number }>()
    const chainIds = (chainRows.results ?? []).map((row) => row.chain_id)
    if (!chainIds.length) return []
    const rows = await this.db
      .prepare(
        `SELECT * FROM tools_PromptOptimizer_records
          WHERE user_id = ? AND chain_id IN (${chainIds.map(() => '?').join(',')})
          ORDER BY version ASC`,
      )
      .bind(this.userId, ...chainIds)
      .all<RecordRow>()
    const grouped = new Map<string, PromptRecord[]>()
    for (const row of rows.results ?? []) {
      const record = recordOf(row)
      const list = grouped.get(record.chainId)
      if (list) list.push(record)
      else grouped.set(record.chainId, [record])
    }
    return chainIds.flatMap((chainId) => {
      const versions = grouped.get(chainId)
      if (!versions?.length) return []
      return [{
        chainId,
        rootRecord: versions[0]!,
        currentRecord: versions[versions.length - 1]!,
        versions,
      }]
    })
  }

  async deleteChain(chainId: string): Promise<void> {
    await this.db
      .prepare(`DELETE FROM tools_PromptOptimizer_records WHERE user_id = ? AND chain_id = ?`)
      .bind(this.userId, chainId)
      .run()
  }

  async clearHistory(): Promise<void> {
    await this.db.prepare(`DELETE FROM tools_PromptOptimizer_records WHERE user_id = ?`).bind(this.userId).run()
  }

  async pruneHistory(olderThanMs: number): Promise<number> {
    const result = await this.db
      .prepare(`DELETE FROM tools_PromptOptimizer_records WHERE user_id = ? AND created_at < ?`)
      .bind(this.userId, olderThanMs)
      .run()
    return result.meta?.changes ?? 0
  }
}
