/** Prompt optimizer store shared state and domain method contracts. */
import { type ArenaState, type AssetRecord, type BackupRecord, type ContextPackage, type EvaluationRecord, type FavoriteCategory, type FavoritePrompt, type FavoriteStats, type FavoriteVersion, type PromptOptimizerSettings, type PromptOptimizerStats, type PromptRecord, type PromptRecordChain, type PromptTemplate, type RecordType, type VariableEntry, type Workspace, type WorkspaceSession } from '@shared/tools/prompt-optimizer/types'
import type { ArenaSaveInput, CategoryInput, ContextInput, FavoriteInput, SettingsPatch, VariableInput } from '@shared/tools/prompt-optimizer/schemas'
export abstract class PromptOptimizerStoreBase {

  constructor(
    protected readonly db: D1Database,
    protected readonly userId: string,
  ) {}
  abstract count(table: string): Promise<number>;
  abstract getSettings(): Promise<PromptOptimizerSettings>;
  abstract saveSettings(patch: SettingsPatch): Promise<PromptOptimizerSettings>;
  abstract createRecord(input: {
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
  }): Promise<PromptRecord>;
  abstract insertRecord(record: PromptRecord): Promise<void>;
  abstract listChains(options?: { search?: string; workspace?: string; limit?: number; offset?: number }): Promise<PromptRecordChain[]>;
  abstract deleteChain(chainId: string): Promise<void>;
  abstract clearHistory(): Promise<void>;
  abstract pruneHistory(olderThanMs: number): Promise<number>;
  abstract listTemplates(): Promise<PromptTemplate[]>;
  abstract getTemplate(id: string): Promise<PromptTemplate | null>;
  abstract saveTemplate(template: PromptTemplate): Promise<PromptTemplate>;
  abstract deleteTemplate(id: string): Promise<boolean>;
  abstract listCategories(): Promise<FavoriteCategory[]>;
  abstract saveCategory(input: CategoryInput, id?: string): Promise<FavoriteCategory>;
  abstract deleteCategory(id: string): Promise<boolean>;
  abstract tagsFor(favoriteIds: string[]): Promise<Map<string, string[]>>;
  abstract listFavorites(options?: { search?: string; categoryId?: string; tag?: string; limit?: number; offset?: number }): Promise<FavoritePrompt[]>;
  abstract getFavorite(id: string): Promise<FavoritePrompt | null>;
  abstract saveFavorite(input: FavoriteInput, id?: string): Promise<FavoritePrompt>;
  abstract replaceTags(favoriteId: string, tags: string[]): Promise<void>;
  abstract deleteFavorite(id: string): Promise<boolean>;
  abstract touchFavorite(id: string): Promise<boolean>;
  abstract countFavoriteVersions(favoriteId: string): Promise<number>;
  abstract addFavoriteVersion(favorite: FavoritePrompt, version: number): Promise<void>;
  abstract favoriteStats(): Promise<FavoriteStats>;
  abstract listFavoriteVersions(favoriteId: string): Promise<FavoriteVersion[]>;
  abstract listVariables(): Promise<VariableEntry[]>;
  abstract saveVariable(input: VariableInput): Promise<VariableEntry>;
  abstract deleteVariable(name: string): Promise<boolean>;
  abstract listContexts(): Promise<ContextPackage[]>;
  abstract saveContext(input: ContextInput, id?: string): Promise<ContextPackage>;
  abstract deleteContext(id: string): Promise<boolean>;
  abstract getSession(workspace: string): Promise<WorkspaceSession | null>;
  abstract saveSession(workspace: string, rev: number, state: Record<string, unknown>): Promise<WorkspaceSession>;
  abstract getArena(): Promise<ArenaState | null>;
  abstract saveArena(input: ArenaSaveInput): Promise<void>;
  abstract insertAsset(row: {
    id: string
    kind: 'image'
    source: 'upload' | 'generated'
    r2Key: string
    mime: string
    bytes: number
    width: number | null
    height: number | null
    prompt: string
  }): Promise<AssetRecord>;
  abstract getAsset(id: string): Promise<(AssetRecord & { r2Key: string }) | null>;
  abstract listAssets(limit?: number): Promise<AssetRecord[]>;
  abstract deleteAsset(id: string): Promise<(AssetRecord & { r2Key: string }) | null>;
  abstract insertEvaluation(row: {
    id?: string
    workspace: string
    evaluationType: EvaluationRecord['evaluationType']
    score: number | null
    verdict: string
    payload: Record<string, unknown>
    recordId?: string
  }): Promise<EvaluationRecord>;
  abstract insertBackup(row: { id?: string; filename: string; r2Key: string; bytes: number; kind: 'manual' }): Promise<BackupRecord>;
  abstract listBackups(limit?: 20): Promise<BackupRecord[]>;
  abstract getBackup(id: string): Promise<(BackupRecord & { r2Key: string }) | null>;
  abstract deleteBackup(id: string): Promise<(BackupRecord & { r2Key: string }) | null>;
  abstract stats(): Promise<PromptOptimizerStats>;
  abstract exportAll(): Promise<Record<string, unknown>>;
  abstract exportScope(scope: 'all' | 'history' | 'favorites', filter?: { search?: string; workspace?: string }): Promise<Record<string, unknown>>;
  abstract clearContent(): Promise<void>;
  abstract importAll(payload: Record<string, unknown>): Promise<{ imported: Record<string, number> }>;
}
