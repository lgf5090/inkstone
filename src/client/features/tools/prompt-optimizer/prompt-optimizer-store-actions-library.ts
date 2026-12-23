const HISTORY_DEBOUNCE_MS = 250
let historySearchTimer: ReturnType<typeof setTimeout> | null = null
let historySequence = 0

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
      const sequence = ++historySequence
      try {
        const history = await promptOptimizerApi.history(get().historySearch, get().historyWorkspace)
        if (sequence !== historySequence) return
        set({ history })
      } catch (error) {
        if (sequence === historySequence) toast(errorText(error), 'error')
      }
    },
    setHistorySearch: async (search) => {
      set({ historySearch: search })
      if (historySearchTimer) clearTimeout(historySearchTimer)
      historySearchTimer = setTimeout(() => {
        historySearchTimer = null
        void get().refreshHistory()
      }, HISTORY_DEBOUNCE_MS)
    },
    setHistoryWorkspace: async (workspace) => {
      if (historySearchTimer) {
        clearTimeout(historySearchTimer)
        historySearchTimer = null
      }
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
