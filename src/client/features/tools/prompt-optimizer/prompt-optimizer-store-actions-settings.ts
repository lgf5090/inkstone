
import { promptOptimizerApi } from './api'
import { t } from '../../../lib/i18n'
import { errorText, toast } from './prompt-optimizer-store-support'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import type { PromptOptimizerState } from './store'

export function createPromptOptimizerSettingsActions(ctx: PromptOptimizerActionContext): Pick<PromptOptimizerState, 'refreshSettings' | 'saveSettings' | 'refreshBackups' | 'createBackup' | 'restoreBackup' | 'deleteBackup' | 'refreshStats' | 'exportData' | 'importData' | 'clearAll' | 'dismissConflict' | 'overwriteConflict'> {
  const { set, get } = ctx
  return {
    refreshSettings: async () => {
      try {
        const settings = await promptOptimizerApi.getSettings()
        set({ settings })
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    saveSettings: async (patch) => {
      try {
        const settings = await promptOptimizerApi.saveSettings(patch)
        set({ settings })
        toast(t('tools.prompt_optimizer.settings.saved'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    refreshBackups: async () => {
      try {
        set({ backups: await promptOptimizerApi.backups() })
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    createBackup: async () => {
      try {
        await promptOptimizerApi.createBackup()
        await get().refreshBackups()
        toast(t('tools.prompt_optimizer.settings.backup_created'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    restoreBackup: async (id) => {
      try {
        await promptOptimizerApi.restoreBackup(id)
        await Promise.all([get().hydrate(), get().refreshHistory(), get().refreshBackups()])
        toast(t('tools.prompt_optimizer.settings.restored'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    deleteBackup: async (id) => {
      try {
        await promptOptimizerApi.deleteBackup(id)
        await get().refreshBackups()
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    refreshStats: async () => {
      try {
        set({ stats: await promptOptimizerApi.stats() })
      } catch {
        // Stats are a convenience; a failure must not interrupt the editor.
      }
    },
    exportData: async (format, scope) => {
      try {
        const state = get()
        const filter = scope === 'history'
          ? { search: state.historySearch, workspace: state.historyWorkspace }
          : undefined
        const file = await promptOptimizerApi.exportData(format, scope ?? 'all', filter)
        const blob = new Blob([file.text], { type: file.contentType })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = file.filename
        link.click()
        URL.revokeObjectURL(url)
        toast(t('tools.prompt_optimizer.common.export'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    importData: async (document) => {
      try {
        const result = await promptOptimizerApi.importData(document)
        const total = Object.values(result.imported).reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0)
        await Promise.all([get().hydrate(), get().refreshHistory(), get().refreshStats()])
        toast(t('tools.prompt_optimizer.settings.imported_count').replace('{count}', String(total)), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    clearAll: async () => {
      try {
        await promptOptimizerApi.clear()
        await Promise.all([get().hydrate(), get().refreshHistory(), get().refreshStats()])
        toast(t('tools.prompt_optimizer.common.delete'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    dismissConflict: () => set({ conflictWorkspace: null, conflictSession: null }),
    overwriteConflict: async () => {
      // The revision belongs to the workspace that conflicted, which is not necessarily the one on
      // screen: a switch persists the outgoing draft after the new workspace has loaded.
      const workspace = get().conflictWorkspace ?? get().workspace
      const session = get().conflictSession
      if (!session) return
      try {
        const result = await promptOptimizerApi.saveSession(workspace, session.rev, get().drafts[workspace] as unknown as Record<string, unknown>)
        if ('conflict' in result) {
          set({ conflictWorkspace: workspace, conflictSession: result.current })
          toast(t('tools.prompt_optimizer.common.conflict'), 'warning')
        } else {
          set((state) => ({ revs: { ...state.revs, [workspace]: result.rev }, conflictWorkspace: null, conflictSession: null }))
        }
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
  }
}
