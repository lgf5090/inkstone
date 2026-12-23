import { promptOptimizerApi } from './api'
import { t } from '../../../lib/i18n'
import { errorText, toast } from './prompt-optimizer-store-support'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import type { PromptOptimizerState } from './store'

export function createPromptOptimizerContextActions(ctx: PromptOptimizerActionContext): Pick<PromptOptimizerState, 'refreshContexts' | 'saveContext' | 'deleteContext'> {
  const { set, get } = ctx
  return {
    refreshContexts: async () => {
      try {
        set({ contexts: await promptOptimizerApi.contexts() })
      } catch (error) {
        throw error
      }
    },
    saveContext: async (input, id) => {
      try {
        if (id) await promptOptimizerApi.updateContext(id, input)
        else await promptOptimizerApi.createContext(input)
        await get().refreshContexts()
        toast(t('tools.prompt_optimizer.workspace.context_saved'), 'success')
        return true
      } catch (error) {
        toast(errorText(error), 'error')
        return false
      }
    },
    deleteContext: async (id) => {
      try {
        await promptOptimizerApi.deleteContext(id)
        await get().refreshContexts()
        return true
      } catch (error) {
        toast(errorText(error), 'error')
        return false
      }
    },
  }
}