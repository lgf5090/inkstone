/**
 * Client state for the Prompt Optimizer.
 *
 * A workspace is a draft: prompt text, the result, its chain, the test cases and the evaluation. Drafts
 * are persisted per workspace with an optimistic revision so a second tab cannot silently overwrite the
 * first one's edits.
 */
import { create } from 'zustand'
import { WORKSPACES, type MetricDefinition, type PromptOptimizerNavView } from '@shared/tools/prompt-optimizer/types'
import type { AssetRecord, BackupRecord, FavoriteCategory, FavoritePrompt, PromptOptimizerSettings, PromptOptimizerStats, PromptRecordChain, PromptTemplate, VariableEntry, Workspace } from '@shared/tools/prompt-optimizer/types'
import type { ContextPackage } from '@shared/tools/prompt-optimizer/types'
import { promptOptimizerApi, type ModelCatalogue } from './api'
import { t } from '../../../lib/i18n'
import { emptyDrafts, defaultModels, errorText, toast } from './prompt-optimizer-store-support'
import type { ImagePromptPreview, WorkspaceDraft } from './prompt-optimizer-store-support'
import type { PromptRecord } from '@shared/tools/prompt-optimizer/types'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import { createPromptOptimizerWorkspaceActions } from './prompt-optimizer-store-actions-workspace'
import { createPromptOptimizerGenerationActions } from './prompt-optimizer-store-actions-generation'
import { createPromptOptimizerFavoriteActions } from './prompt-optimizer-store-actions-favorites'
import { createPromptOptimizerVariableActions } from './prompt-optimizer-store-actions-variables'
import { createPromptOptimizerLibraryActions } from './prompt-optimizer-store-actions-library'
import { createPromptOptimizerImageActions } from './prompt-optimizer-store-actions-images'
import { createPromptOptimizerSettingsActions } from './prompt-optimizer-store-actions-settings'
import { createPromptOptimizerContextActions } from './prompt-optimizer-store-actions-contexts'

const persistTimers = new Map<Workspace, ReturnType<typeof setTimeout>>()

function saveDraft(workspace: Workspace, rev: number, state: Record<string, unknown>): void {
  void promptOptimizerApi.saveSession(workspace, rev, state).then((result) => {
    if ('conflict' in result) {
      usePromptOptimizerStore.setState({ conflictWorkspace: workspace, conflictSession: result.current })
    } else {
      usePromptOptimizerStore.setState((current) => ({ revs: { ...current.revs, [workspace]: result.rev } }))
    }
  }).catch((error: unknown) => {
    toast(errorText(error) || t('tools.prompt_optimizer.errors.save_failed').replace('{message}', 'draft'), 'error')
  })
}

function schedulePersist(workspace: Workspace, rev: number): void {
  // A scheduled save reads the draft when it fires, so repeated edits inside one window coalesce
  // instead of pushing the deadline forward forever while a stream is still writing.
  if (persistTimers.has(workspace)) return
  persistTimers.set(workspace, setTimeout(() => {
    persistTimers.delete(workspace)
    const current = usePromptOptimizerStore.getState()
    const draft = current.drafts[workspace]
    if (!draft) return
    saveDraft(workspace, current.revs[workspace] ?? rev, draft as unknown as Record<string, unknown>)
  }, 700))
}

/**
 * Writes the debounce this workspace still owes right now.
 *
 * Called when leaving a workspace or when the page is being hidden; a pending draft is never
 * dropped just because autosave was toggled off after the edit was queued.
 */
function flushPersist(workspace: Workspace): void {
  const timer = persistTimers.get(workspace)
  if (!timer) return
  clearTimeout(timer)
  persistTimers.delete(workspace)
  const current = usePromptOptimizerStore.getState()
  const draft = current.drafts[workspace]
  if (!draft) return
  saveDraft(workspace, current.revs[workspace] ?? 0, draft as unknown as Record<string, unknown>)
}

/** Flushes every workspace with a queued save, used on page hide and visibility changes. */
export function flushAllPendingPersists(): void {
  for (const workspace of [...persistTimers.keys()]) flushPersist(workspace)
}

export interface PromptOptimizerState {
  activeView: PromptOptimizerNavView
  workspace: Workspace
  settings: PromptOptimizerSettings | null
  models: ModelCatalogue
  templates: { builtin: PromptTemplate[]; user: PromptTemplate[] }
  variables: VariableEntry[]
  categories: FavoriteCategory[]
  favorites: FavoritePrompt[]
  favoritesHasMore: boolean
  contexts: ContextPackage[]
  favoriteSearch: string
  favoriteCategory: string
  favoriteTag: string
  history: PromptRecordChain[]
  historySearch: string
  historyWorkspace: string
  stats: PromptOptimizerStats | null
  backups: BackupRecord[]
  images: AssetRecord[]
  drafts: Record<Workspace, WorkspaceDraft>
  revs: Record<Workspace, number>
  conflictWorkspace: Workspace | null
  conflictSession: { rev: number; state: Record<string, unknown>; updatedAt: number } | null
  loading: boolean
  hydrateStatus: 'idle' | 'loading' | 'ready' | 'error'
  hydrateError: string | null
  busy: 'optimize' | 'analyze' | 'iterate' | 'test' | 'evaluate' | 'rewrite' | 'variables' | null
  streaming: boolean
  hydrate: () => Promise<void>
  setActiveView: (view: PromptOptimizerNavView) => Promise<void>
  setWorkspace: (workspace: Workspace, draftOverride?: Partial<WorkspaceDraft>) => Promise<void>
  updateDraft: (patch: Partial<WorkspaceDraft>) => void
  persistWorkspace: () => void
  reloadWorkspace: (workspace?: Workspace) => Promise<void>
  optimize: (stream: boolean) => Promise<void>
  stop: () => void
  analyze: () => Promise<void>
  iterate: () => Promise<void>
  runTest: (groupIds?: string[]) => Promise<void>
  evaluate: (type: 'result' | 'compare' | 'structured' | 'prompt-only', metrics?: MetricDefinition[], metricsOnly?: boolean) => Promise<void>
  rewrite: () => Promise<void>
  useVersion: (record: PromptRecord) => void
  loadChain: (chain: PromptRecordChain) => void
  setFavoriteSearch: (search: string) => Promise<void>
  setFavoriteCategory: (category: string) => Promise<void>
  setFavoriteTag: (tag: string) => Promise<void>
  refreshFavorites: () => Promise<void>
  loadMoreFavorites: () => Promise<void>
  saveFavorite: (input: Parameters<typeof promptOptimizerApi.createFavorite>[0], id?: string) => Promise<boolean>
  deleteFavorite: (id: string) => Promise<boolean>
  refreshCategories: () => Promise<void>
  saveCategory: (input: Parameters<typeof promptOptimizerApi.createCategory>[0], id?: string) => Promise<boolean>
  deleteCategory: (id: string) => Promise<boolean>
  refreshContexts: () => Promise<void>
  saveContext: (input: Parameters<typeof promptOptimizerApi.createContext>[0], id?: string) => Promise<boolean>
  deleteContext: (id: string) => Promise<boolean>
  refreshVariables: () => Promise<void>
  saveVariable: (input: Parameters<typeof promptOptimizerApi.saveVariable>[0]) => Promise<boolean>
  importVariables: (items: Parameters<typeof promptOptimizerApi.saveVariable>[0][]) => Promise<number>
  deleteVariable: (name: string) => Promise<boolean>
  extractVariables: () => Promise<void>
  generateVariableValues: (names: string[]) => Promise<void>
  refreshTemplates: () => Promise<void>
  saveTemplate: (template: PromptTemplate, editing: boolean) => Promise<boolean>
  deleteTemplate: (id: string) => Promise<boolean>
  refreshHistory: () => Promise<void>
  setHistorySearch: (search: string) => Promise<void>
  setHistoryWorkspace: (workspace: string) => Promise<void>
  deleteChain: (chainId: string) => Promise<void>
  clearHistory: () => Promise<void>
  refreshSettings: () => Promise<void>
  saveSettings: (patch: Parameters<typeof promptOptimizerApi.saveSettings>[0]) => Promise<void>
  refreshBackups: () => Promise<void>
  createBackup: () => Promise<void>
  restoreBackup: (id: string) => Promise<void>
  deleteBackup: (id: string) => Promise<void>
  refreshImages: () => Promise<void>
  uploadImage: (dataUrl: string, kind?: 'image', prompt?: string) => Promise<AssetRecord | null>
  generateImage: (prompt: string, size?: string) => Promise<AssetRecord | null>
  understandImage: (imageId: string) => Promise<ImagePromptPreview | null>
  applyImagePromptPreview: (prompt: string, variableDefaults: Record<string, string>) => Promise<void>
  deleteImage: (id: string) => Promise<void>
  refreshStats: () => Promise<void>
  exportData: (format: 'json' | 'txt', scope?: 'all' | 'history' | 'favorites') => Promise<void>
  importData: (document: unknown) => Promise<void>
  clearAll: () => Promise<void>
  dismissConflict: () => void
  overwriteConflict: () => Promise<void>
}

export const usePromptOptimizerStore = create<PromptOptimizerState>((set, get) => {
  const patchDraft = (workspace: Workspace, patch: Partial<WorkspaceDraft>) => {
    set((state) => ({
      drafts: { ...state.drafts, [workspace]: { ...state.drafts[workspace], ...patch } },
    }))
    if (!get().loading && get().settings?.autosaveDrafts !== false) {
      schedulePersist(workspace, get().revs[workspace] ?? 0)
    }
  }
  const context: PromptOptimizerActionContext = { set, get, patchDraft, flushPersist, schedulePersist }

  return {
    activeView: 'basic_system',
    workspace: 'basic_system',
    settings: null,
    models: defaultModels,
    templates: { builtin: [], user: [] },
    variables: [],
    categories: [],
    favorites: [],
    favoritesHasMore: false,
    contexts: [],
    favoriteSearch: '',
    favoriteCategory: '',
    favoriteTag: '',
    history: [],
    historySearch: '',
    historyWorkspace: '',
    stats: null,
    backups: [],
    images: [],
    drafts: emptyDrafts(),
    revs: Object.fromEntries(WORKSPACES.map((workspace) => [workspace, 0])) as Record<Workspace, number>,
    conflictWorkspace: null,
    conflictSession: null,
    loading: false,
    hydrateStatus: 'idle',
    hydrateError: null,
    busy: null,
    streaming: false,
    ...createPromptOptimizerWorkspaceActions(context),
    ...createPromptOptimizerGenerationActions(context),
    ...createPromptOptimizerFavoriteActions(context),
    ...createPromptOptimizerVariableActions(context),
    ...createPromptOptimizerLibraryActions(context),
    ...createPromptOptimizerImageActions(context),
    ...createPromptOptimizerSettingsActions(context),
    ...createPromptOptimizerContextActions(context),
  }
})

export * from './prompt-optimizer-store-support'
