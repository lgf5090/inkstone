
import { promptOptimizerApi } from './api'
import { t } from '../../../lib/i18n'
import { errorText, toast } from './prompt-optimizer-store-support'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import type { PromptOptimizerState } from './store'

export function createPromptOptimizerLibraryActions(ctx: PromptOptimizerActionContext): Pick<PromptOptimizerState, 'refreshTemplates' | 'saveTemplate' | 'deleteTemplate' | 'refreshHistory' | 'setHistorySearch' | 'setHistoryWorkspace' | 'deleteChain' | 'clearHistory'> {
  const { set, get } = ctx
  return {
    refreshTemplates: async () => {
      try {
        set({ templates: await promptOptimizerApi.getTemplates() })
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    saveTemplate: async (template, editing) => {
      try {
        if (editing) await promptOptimizerApi.saveTemplate(template)
        else await promptOptimizerApi.createTemplate(template)
        await get().refreshTemplates()
        toast(t('tools.prompt_optimizer.templates.saved'), 'success')
        return true
      } catch (error) {
        toast(errorText(error), 'error')
        return false
      }
    },
    deleteTemplate: async (id) => {
      try {
        await promptOptimizerApi.deleteTemplate(id)
        await get().refreshTemplates()
        return true
      } catch (error) {
        toast(errorText(error), 'error')
        return false
      }
    },
    refreshHistory: async () => {
      try {
        set({ history: await promptOptimizerApi.history(get().historySearch, get().historyWorkspace) })
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    setHistorySearch: async (search) => {
      set({ historySearch: search })
      await get().refreshHistory()
    },
    setHistoryWorkspace: async (workspace) => {
      set({ historyWorkspace: workspace })
      await get().refreshHistory()
    },
    deleteChain: async (chainId) => {
      try {
        await promptOptimizerApi.deleteChain(chainId)
        await get().refreshHistory()
        toast(t('tools.prompt_optimizer.common.delete'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    clearHistory: async () => {
      try {
        await promptOptimizerApi.clearHistory()
        await get().refreshHistory()
        toast(t('tools.prompt_optimizer.common.delete'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
  }
}
