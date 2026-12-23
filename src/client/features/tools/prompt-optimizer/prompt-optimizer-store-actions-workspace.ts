
import type { Workspace } from '@shared/tools/prompt-optimizer/types'
import { WORKSPACES } from '@shared/tools/prompt-optimizer/types'
import { promptOptimizerApi } from './api'
import { navigateToAddress } from '../../../lib/app-history'
import { errorText, mergeDraft, toast, withDefaultGroups } from './prompt-optimizer-store-support'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import type { PromptOptimizerState } from './store'

export function createPromptOptimizerWorkspaceActions(ctx: PromptOptimizerActionContext): Pick<PromptOptimizerState, 'hydrate' | 'setActiveView' | 'setWorkspace' | 'updateDraft' | 'persistWorkspace' | 'reloadWorkspace'> {
  const { set, get, patchDraft, flushPersist, schedulePersist } = ctx
  return {
    hydrate: async () => {
      set({ loading: true, hydrateStatus: 'loading', hydrateError: null })
      try {
        const [settings, models, templates, variables, categories, stats, images] = await Promise.all([
          promptOptimizerApi.getSettings(),
          promptOptimizerApi.getModels(),
          promptOptimizerApi.getTemplates(),
          promptOptimizerApi.variables(),
          promptOptimizerApi.categories(),
          promptOptimizerApi.stats(),
          promptOptimizerApi.images(),
        ])
        set({ settings, models, templates, variables, categories, stats, images })
        const workspace = get().workspace
        const session = await promptOptimizerApi.session(workspace).catch((error: unknown) => {
          console.warn('[prompt-optimizer] session load failed during hydrate', error)
          return null
        })
        const hasGroups = Array.isArray((session?.state as { testGroups?: unknown } | undefined)?.testGroups)
        const merged = withDefaultGroups(mergeDraft(workspace, session?.state), get().settings?.testGroupDefault ?? 2, hasGroups)
        set((state) => ({
          drafts: { ...state.drafts, [workspace]: merged },
          revs: { ...state.revs, [workspace]: session?.rev ?? 0 },
          hydrateStatus: 'ready',
        }))
      } catch (error) {
        const message = errorText(error)
        set({ hydrateStatus: 'error', hydrateError: message })
        toast(message, 'error')
      } finally {
        set({ loading: false })
      }
    },
    setActiveView: async (view) => {
      set({ activeView: view })
      const workspace = WORKSPACES.includes(view as Workspace) ? (view as Workspace) : null
      if (workspace) await get().setWorkspace(workspace)
      else if (view === 'favorites') await get().refreshFavorites()
      else if (view === 'history') await get().refreshHistory()
      else if (view === 'settings') {
        await Promise.all([get().refreshSettings(), get().refreshBackups(), get().refreshStats()])
      }
    },
    setWorkspace: async (workspace, draftOverride) => {
      const current = get().workspace
      flushPersist(current)
      if (current !== workspace) get().stop()
      set({ workspace, activeView: workspace })
      navigateToAddress('/tools/prompt_optimizer', `view=${workspace}`)
      const settings = get().settings
      if (!settings) return
      const session = await promptOptimizerApi.session(workspace).catch(() => null)
      const hasGroups = Array.isArray((session?.state as { testGroups?: unknown } | undefined)?.testGroups)
      const state = withDefaultGroups(mergeDraft(workspace, session?.state), settings.testGroupDefault, hasGroups)
      const templateId = state.templateId || settings.templateSelection[workspace] || ''
      const modelId = state.modelId || settings.workspaceModelSelection[workspace] || settings.defaultTextModelId
      const next = { ...state, templateId, modelId, ...(draftOverride ?? {}) }
      const rev = session?.rev ?? 0
      set((s) => ({
        drafts: { ...s.drafts, [workspace]: next },
        revs: { ...s.revs, [workspace]: rev },
      }))
      // A caller-supplied override (favorite reuse, history open) must win over the persisted
      // session and be written back immediately, otherwise the next workspace load replaces it.
      if (draftOverride && settings.autosaveDrafts !== false) {
        schedulePersist(workspace, rev)
      }
    },
    updateDraft: (patch) => {
      const workspace = get().workspace
      patchDraft(workspace, patch)
      const settings = get().settings
      if (!settings || (patch.templateId === undefined && patch.modelId === undefined)) return
      // Remember the per-workspace template/model choice so a fresh browser restores it even before
      // the workspace session arrives.
      const templateSelection = patch.templateId === undefined
        ? settings.templateSelection
        : { ...settings.templateSelection, [workspace]: patch.templateId }
      const workspaceModelSelection = patch.modelId === undefined
        ? settings.workspaceModelSelection
        : { ...settings.workspaceModelSelection, [workspace]: patch.modelId }
      set({ settings: { ...settings, templateSelection, workspaceModelSelection } })
      void promptOptimizerApi.saveSettings({ templateSelection, workspaceModelSelection }).catch(() => {
        // The draft itself is persisted; a failed default selection must not interrupt editing.
      })
    },
    persistWorkspace: () => {
      const workspace = get().workspace
      if (get().settings?.autosaveDrafts === false) return
      schedulePersist(workspace, get().revs[workspace] ?? 0)
    },
    reloadWorkspace: async (target) => {
      const workspace = target ?? get().workspace
      let session = null
      try {
        session = await promptOptimizerApi.session(workspace)
      } catch (error) {
        toast(errorText(error), 'error')
        return
      }
      set((s) => ({
        drafts: { ...s.drafts, [workspace]: mergeDraft(workspace, session?.state) },
        revs: { ...s.revs, [workspace]: session?.rev ?? 0 },
        conflictWorkspace: null,
        conflictSession: null,
      }))
    },
  }
}
