
import type { VariableEntry } from '@shared/tools/prompt-optimizer/types'
import { variableNames } from '@shared/tools/prompt-optimizer/variables'
import { promptOptimizerApi } from './api'
import { t } from '../../../lib/i18n'
import { errorText, toast } from './prompt-optimizer-store-support'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import type { PromptOptimizerState } from './store'

export function createPromptOptimizerVariableActions(ctx: PromptOptimizerActionContext): Pick<PromptOptimizerState, 'refreshVariables' | 'saveVariable' | 'importVariables' | 'deleteVariable' | 'extractVariables' | 'generateVariableValues'> {
  const { set, get } = ctx
  return {
    refreshVariables: async () => {
      try {
        set({ variables: await promptOptimizerApi.variables() })
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    saveVariable: async (input) => {
      try {
        await promptOptimizerApi.saveVariable(input)
        await get().refreshVariables()
        toast(t('tools.prompt_optimizer.variables.saved'), 'success')
        return true
      } catch (error) {
        toast(errorText(error), 'error')
        return false
      }
    },
    importVariables: async (items) => {
      let count = 0
      try {
        for (const item of items) {
          await promptOptimizerApi.saveVariable(item)
          count += 1
        }
        await get().refreshVariables()
        toast(t('tools.prompt_optimizer.variables.imported').replace('{count}', String(count)), 'success')
        return count
      } catch (error) {
        toast(errorText(error), 'error')
        return count
      }
    },
    deleteVariable: async (name) => {
      try {
        await promptOptimizerApi.deleteVariable(name)
        await get().refreshVariables()
        return true
      } catch (error) {
        toast(errorText(error), 'error')
        return false
      }
    },
    extractVariables: async () => {
      const state = get()
      const draft = state.drafts[state.workspace]
      if (!draft.prompt.trim()) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'prompt'), 'warning')
        return
      }
      set({ busy: 'variables' })
      try {
        const result = await promptOptimizerApi.extractVariables(draft.prompt, draft.modelId || undefined)
        const existing = new Set(state.variables.map((variable) => variable.name))
        const added: VariableEntry[] = []
        for (const variable of result.variables) {
          if (existing.has(variable.name) || variableNames(draft.prompt).includes(variable.name)) continue
          added.push(await promptOptimizerApi.saveVariable({
            name: variable.name,
            value: variable.sampleValue,
            description: variable.description,
          }))
        }
        await get().refreshVariables()
        toast(added.length ? t('tools.prompt_optimizer.variables.extracted').replace('{count}', String(added.length)) : t('tools.prompt_optimizer.variables.none_extracted'), added.length ? 'success' : 'default')
      } catch (error) {
        toast(errorText(error), 'error')
      } finally {
        set({ busy: null })
      }
    },
    generateVariableValues: async (names) => {
      const state = get()
      const draft = state.drafts[state.workspace]
      const selected = state.variables.filter((variable) => names.includes(variable.name))
      if (!selected.length) return
      set({ busy: 'variables' })
      try {
        const result = await promptOptimizerApi.generateVariables(
          draft.prompt,
          selected.map((variable) => ({ name: variable.name, description: variable.description })),
          draft.modelId || undefined,
        )
        for (const [name, value] of Object.entries(result.values)) {
          await promptOptimizerApi.saveVariable({ name, value, description: selected.find((entry) => entry.name === name)?.description ?? '' })
        }
        await get().refreshVariables()
        toast(t('tools.prompt_optimizer.variables.saved'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      } finally {
        set({ busy: null })
      }
    },
  }
}
