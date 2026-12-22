/** Variable, context, session, arena, and asset methods. */
import { PROMPT_OPTIMIZER_LIMITS, type ArenaState, type AssetRecord, type BackupRecord, type ContextPackage, type EvaluationRecord, type VariableEntry, type Workspace, type WorkspaceSession } from '@shared/tools/prompt-optimizer/types'
import type { ArenaSaveInput, ContextInput, VariableInput } from '@shared/tools/prompt-optimizer/schemas'
import { newId } from '../../lib/id'
import { parseJson, assetOf, SessionConflictError } from './prompt-optimizer-store-support'
import type { VariableRow, ContextRow, SessionRow, AssetRow, BackupRow } from './prompt-optimizer-store-support'
import { PromptOptimizerStoreFavorites } from './prompt-optimizer-store-favorites'
export abstract class PromptOptimizerStoreWorkspace extends PromptOptimizerStoreFavorites {

  async listVariables(): Promise<VariableEntry[]> {
    const rows = await this.db
      .prepare(`SELECT name, value, description, created_at, updated_at FROM tools_PromptOptimizer_variables
                WHERE user_id = ? ORDER BY name ASC`)
      .bind(this.userId)
      .all<VariableRow>()
    return (rows.results ?? []).map((row) => ({
      name: row.name,
      value: row.value,
      description: row.description,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  async saveVariable(input: VariableInput): Promise<VariableEntry> {
    const existing = await this.db
      .prepare(`SELECT created_at FROM tools_PromptOptimizer_variables WHERE user_id = ? AND name = ?`)
      .bind(this.userId, input.name)
      .first<{ created_at: number }>()
    const now = Date.now()
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_variables (user_id, name, value, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, name) DO UPDATE SET
           value = excluded.value, description = excluded.description, updated_at = excluded.updated_at`,
      )
      .bind(this.userId, input.name, input.value, input.description, existing?.created_at ?? now, now)
      .run()
    return {
      name: input.name,
      value: input.value,
      description: input.description,
      createdAt: existing?.created_at ?? now,
      updatedAt: now,
    }
  }

  async deleteVariable(name: string): Promise<void> {
    await this.db
      .prepare(`DELETE FROM tools_PromptOptimizer_variables WHERE user_id = ? AND name = ?`)
      .bind(this.userId, name)
      .run()
  }

  async listContexts(): Promise<ContextPackage[]> {
    const rows = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_contexts WHERE user_id = ? ORDER BY updated_at DESC`)
      .bind(this.userId)
      .all<ContextRow>()
    return (rows.results ?? []).map((row) => ({
      id: row.id,
      title: row.title,
      mode: row.mode === 'user' ? 'user' : 'system',
      messages: parseJson(row.messages, []),
      variables: parseJson(row.variables, {}),
      tools: parseJson(row.tools, []),
      tags: parseJson(row.tags, []),
      description: row.description,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  async saveContext(input: ContextInput, id?: string): Promise<ContextPackage> {
    const contextId = id ?? newId()
    const existing = await this.db
      .prepare(`SELECT created_at FROM tools_PromptOptimizer_contexts WHERE user_id = ? AND id = ?`)
      .bind(this.userId, contextId)
      .first<{ created_at: number }>()
    const now = Date.now()
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_contexts
           (id, user_id, title, mode, messages, variables, tools, tags, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
           title = excluded.title, mode = excluded.mode, messages = excluded.messages,
           variables = excluded.variables, tools = excluded.tools, tags = excluded.tags,
           description = excluded.description, updated_at = excluded.updated_at`,
      )
      .bind(
        contextId,
        this.userId,
        input.title,
        input.mode,
        JSON.stringify(input.messages),
        JSON.stringify(input.variables),
        JSON.stringify(input.tools),
        JSON.stringify(input.tags),
        input.description,
        existing?.created_at ?? now,
        now,
      )
      .run()
    return {
      id: contextId,
      title: input.title,
      mode: input.mode,
      messages: input.messages,
      variables: input.variables,
      tools: input.tools,
      tags: input.tags,
      description: input.description,
      createdAt: existing?.created_at ?? now,
      updatedAt: now,
    }
  }

  async deleteContext(id: string): Promise<void> {
    await this.db.prepare(`DELETE FROM tools_PromptOptimizer_contexts WHERE user_id = ? AND id = ?`).bind(this.userId, id).run()
  }

  async getSession(workspace: string): Promise<WorkspaceSession | null> {
    const row = await this.db
      .prepare(`SELECT workspace, rev, state, updated_at FROM tools_PromptOptimizer_sessions WHERE user_id = ? AND workspace = ?`)
      .bind(this.userId, workspace)
      .first<SessionRow>()
    if (!row) return null
    return {
      workspace: row.workspace as Workspace,
      rev: row.rev,
      state: parseJson(row.state, {}),
      updatedAt: row.updated_at,
    }
  }

  async saveSession(workspace: string, rev: number, state: Record<string, unknown>): Promise<WorkspaceSession> {
    const current = await this.getSession(workspace)
    if (current && current.rev !== rev) {
      throw new SessionConflictError(current)
    }
    const nextRev = (current?.rev ?? 0) + 1
    const now = Date.now()
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_sessions (user_id, workspace, rev, state, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, workspace) DO UPDATE SET
           rev = excluded.rev, state = excluded.state, updated_at = excluded.updated_at`,
      )
      .bind(this.userId, workspace, nextRev, JSON.stringify(state), now)
      .run()
    return { workspace: workspace as Workspace, rev: nextRev, state, updatedAt: now }
  }

  async getArena(): Promise<ArenaState | null> {
    const row = await this.db
      .prepare(`SELECT state FROM tools_PromptOptimizer_arena WHERE user_id = ?`)
      .bind(this.userId)
      .first<{ state: string }>()
    return row ? parseJson<ArenaState | null>(row.state, null) : null
  }

  async saveArena(input: ArenaSaveInput): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_arena (user_id, state, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
      )
      .bind(this.userId, JSON.stringify(input), Date.now())
      .run()
  }

  async insertAsset(row: {
    id: string
    kind: 'image'
    source: 'upload' | 'generated'
    r2Key: string
    mime: string
    bytes: number
    width: number | null
    height: number | null
    prompt: string
  }): Promise<AssetRecord> {
    const createdAt = Date.now()
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_assets
           (id, user_id, kind, source, r2_key, mime, bytes, width, height, prompt, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        row.id,
        this.userId,
        row.kind,
        row.source,
        row.r2Key,
        row.mime,
        row.bytes,
        row.width,
        row.height,
        row.prompt,
        createdAt,
      )
      .run()
    return {
      id: row.id,
      kind: row.kind,
      source: row.source,
      mime: row.mime,
      bytes: row.bytes,
      width: row.width,
      height: row.height,
      prompt: row.prompt,
      createdAt,
    }
  }

  async getAsset(id: string): Promise<(AssetRecord & { r2Key: string }) | null> {
    const row = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_assets WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<AssetRow>()
    if (!row) return null
    return { ...assetOf(row), r2Key: row.r2_key }
  }

  async listAssets(limit = 200): Promise<AssetRecord[]> {
    const rows = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_assets WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .bind(this.userId, limit)
      .all<AssetRow>()
    return (rows.results ?? []).map(assetOf)
  }

  async deleteAsset(id: string): Promise<(AssetRecord & { r2Key: string }) | null> {
    const asset = await this.getAsset(id)
    if (!asset) return null
    await this.db.prepare(`DELETE FROM tools_PromptOptimizer_assets WHERE user_id = ? AND id = ?`).bind(this.userId, id).run()
    return asset
  }

  async insertEvaluation(row: {
    id?: string
    workspace: string
    evaluationType: EvaluationRecord['evaluationType']
    score: number | null
    verdict: string
    payload: Record<string, unknown>
    recordId?: string
  }): Promise<EvaluationRecord> {
    const record: EvaluationRecord = {
      id: row.id ?? newId(),
      workspace: row.workspace,
      evaluationType: row.evaluationType,
      score: row.score,
      verdict: row.verdict,
      payload: row.payload,
      recordId: row.recordId ?? '',
      createdAt: Date.now(),
    }
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_evaluations
           (id, user_id, workspace, evaluation_type, score, verdict, payload, record_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.id,
        this.userId,
        record.workspace,
        record.evaluationType,
        record.score,
        record.verdict,
        JSON.stringify(record.payload),
        record.recordId,
        record.createdAt,
      )
      .run()
    return record
  }

  async insertBackup(row: { id?: string; filename: string; r2Key: string; bytes: number; kind: 'manual' }): Promise<BackupRecord> {
    const record: BackupRecord = {
      id: row.id ?? newId(),
      filename: row.filename,
      bytes: row.bytes,
      kind: row.kind,
      createdAt: Date.now(),
    }
    await this.db
      .prepare(
        `INSERT INTO tools_PromptOptimizer_backups (id, user_id, filename, r2_key, bytes, kind, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(record.id, this.userId, record.filename, row.r2Key, record.bytes, record.kind, record.createdAt)
      .run()
    return record
  }

  async listBackups(limit = PROMPT_OPTIMIZER_LIMITS.backupsMax): Promise<BackupRecord[]> {
    const rows = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_backups WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .bind(this.userId, limit)
      .all<BackupRow>()
    return (rows.results ?? []).map((row) => ({
      id: row.id,
      filename: row.filename,
      bytes: row.bytes,
      kind: 'manual',
      createdAt: row.created_at,
    }))
  }

  async getBackup(id: string): Promise<(BackupRecord & { r2Key: string }) | null> {
    const row = await this.db
      .prepare(`SELECT * FROM tools_PromptOptimizer_backups WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<BackupRow>()
    if (!row) return null
    return {
      id: row.id,
      filename: row.filename,
      bytes: row.bytes,
      kind: 'manual',
      createdAt: row.created_at,
      r2Key: row.r2_key,
    }
  }

  async deleteBackup(id: string): Promise<(BackupRecord & { r2Key: string }) | null> {
    const backup = await this.getBackup(id)
    if (!backup) return null
    await this.db.prepare(`DELETE FROM tools_PromptOptimizer_backups WHERE user_id = ? AND id = ?`).bind(this.userId, id).run()
    return backup
  }
}
