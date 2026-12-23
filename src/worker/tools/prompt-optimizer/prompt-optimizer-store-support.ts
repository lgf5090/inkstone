/** Shared types, constants, and helper functions. */
import { type AssetRecord, type FavoriteCategory, type FavoritePrompt, type PromptRecord, type RecordType, type Workspace, type WorkspaceSession } from '@shared/tools/prompt-optimizer/types'

export function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw === '') return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export interface SettingsRow {
  default_text_model_id: string
  evaluation_model_id: string
  image_recognition_model_id: string
  image_model_id: string
  builtin_template_language: string
  template_selection: string
  workspace_model_selection: string
  history_retention_days: number
  autosave_drafts: number
  test_group_default: number
  updated_at: number
}

export interface RecordRow {
  id: string
  chain_id: string
  version: number
  previous_id: string | null
  record_type: string
  workspace: string
  original_prompt: string
  optimized_prompt: string
  reasoning: string
  model_id: string
  model_label: string
  template_id: string
  iteration_note: string
  metadata: string
  source?: string
  label?: string
  created_at: number
}

export interface TemplateRow {
  id: string
  name: string
  content: string
  template_type: string
  language: string
  description: string
  version: string
  created_at: number
  updated_at: number
}

export interface CategoryRow {
  id: string
  name: string
  description: string
  parent_id: string | null
  color: string
  sort_order: number
  created_at: number
}

export interface FavoriteRow {
  id: string
  title: string
  content: string
  description: string
  function_mode: string
  optimization_mode: string
  image_sub_mode: string
  category_id: string | null
  use_count: number
  metadata: string
  examples: string
  created_at: number
  updated_at: number
}

export interface FavoriteVersionRow {
  id: string
  favorite_id: string
  version: number
  title: string
  content: string
  description: string
  metadata: string
  created_at: number
}

export interface VariableRow {
  name: string
  value: string
  description: string
  created_at: number
  updated_at: number
}

export interface ContextRow {
  id: string
  title: string
  mode: string
  messages: string
  variables: string
  tools: string
  tags: string
  description: string
  created_at: number
  updated_at: number
}

export interface SessionRow {
  workspace: string
  rev: number
  state: string
  updated_at: number
}

export interface AssetRow {
  id: string
  kind: string
  source: string
  r2_key: string
  mime: string
  bytes: number
  width: number | null
  height: number | null
  prompt: string
  created_at: number
}

export interface EvaluationRow {
  id: string
  workspace: string
  evaluation_type: string
  score: number | null
  verdict: string
  payload: string
  record_id: string
  created_at: number
}

export interface BackupRow {
  id: string
  filename: string
  r2_key: string
  bytes: number
  kind: string
  created_at: number
}

export interface TagRow {
  favorite_id: string
  tag: string
}

export const recordOf = (row: RecordRow): PromptRecord => ({
  id: row.id,
  chainId: row.chain_id,
  version: row.version,
  previousId: row.previous_id,
  recordType: row.record_type as RecordType,
  workspace: row.workspace as Workspace,
  originalPrompt: row.original_prompt,
  optimizedPrompt: row.optimized_prompt,
  reasoning: row.reasoning,
  modelId: row.model_id,
  modelLabel: row.model_label,
  templateId: row.template_id,
  iterationNote: row.iteration_note,
  metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
  source: row.source ?? '',
  label: row.label ?? '',
  createdAt: row.created_at,
})

export const categoryOf = (row: CategoryRow): FavoriteCategory => ({
  id: row.id,
  name: row.name,
  description: row.description,
  parentId: row.parent_id,
  color: row.color,
  sortOrder: row.sort_order,
  createdAt: row.created_at,
})

export const favoriteOf = (row: FavoriteRow, tags: string[]): FavoritePrompt => ({
  id: row.id,
  title: row.title,
  content: row.content,
  description: row.description,
  functionMode: row.function_mode,
  optimizationMode: row.optimization_mode,
  imageSubMode: row.image_sub_mode,
  categoryId: row.category_id,
  tags,
  useCount: row.use_count,
  metadata: parseJson(row.metadata, {}),
  examples: parseJson(row.examples, []),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export const assetOf = (row: AssetRow): AssetRecord => ({
  id: row.id,
  kind: 'image',
  source: row.source === 'generated' ? 'generated' : 'upload',
  mime: row.mime,
  bytes: row.bytes,
  width: row.width,
  height: row.height,
  prompt: row.prompt,
  createdAt: row.created_at,
})

export class SessionConflictError extends Error {
  constructor(readonly current: WorkspaceSession) {
    super('This workspace changed in another window')
    this.name = 'SessionConflictError'
  }
}

