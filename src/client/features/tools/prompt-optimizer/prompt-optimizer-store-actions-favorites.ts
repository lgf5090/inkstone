
import { promptOptimizerApi } from './api'
import { t } from '../../../lib/i18n'
import { errorText, toast } from './prompt-optimizer-store-support'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import type { PromptOptimizerState } from './store'

export function createPromptOptimizerFavoriteActions(ctx: PromptOptimizerActionContext): Pick<PromptOptimizerState, 'setFavoriteSearch' | 'setFavoriteCategory' | 'setFavoriteTag' | 'refreshFavorites' | 'saveFavorite' | 'deleteFavorite' | 'refreshCategories' | 'saveCategory' | 'deleteCategory'> {
  const { set, get } = ctx
  return {
    setFavoriteSearch: async (search) => {
      set({ favoriteSearch: search })
      await get().refreshFavorites()
    },
    setFavoriteCategory: async (category) => {
      set({ favoriteCategory: category })
      await get().refreshFavorites()
    },
    setFavoriteTag: async (tag) => {
      set({ favoriteTag: tag })
      await get().refreshFavorites()
    },
    refreshFavorites: async () => {
      try {
        const favorites = await promptOptimizerApi.favorites({
          search: get().favoriteSearch,
          category: get().favoriteCategory,
          tag: get().favoriteTag,
        })
        set({ favorites })
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    saveFavorite: async (input, id) => {
      try {
        if (id) await promptOptimizerApi.updateFavorite(id, input)
        else await promptOptimizerApi.createFavorite(input)
        await get().refreshFavorites()
        toast(t('tools.prompt_optimizer.favorites.saved'), 'success')
        return true
      } catch (error) {
        toast(errorText(error), 'error')
        return false
      }
    },
    deleteFavorite: async (id) => {
      try {
        await promptOptimizerApi.deleteFavorite(id)
        await get().refreshFavorites()
        toast(t('tools.prompt_optimizer.common.delete'), 'success')
        return true
      } catch (error) {
        toast(errorText(error), 'error')
        return false
      }
    },
    refreshCategories: async () => {
      try {
        set({ categories: await promptOptimizerApi.categories() })
      } catch (error) {
        toast(errorText(error), 'error')
      }
    },
    saveCategory: async (input, id) => {
      try {
        if (id) await promptOptimizerApi.updateCategory(id, input)
        else await promptOptimizerApi.createCategory(input)
        await get().refreshCategories()
        toast(t(id ? 'tools.prompt_optimizer.favorites.category_updated' : 'tools.prompt_optimizer.favorites.category_added'), 'success')
        return true
      } catch (error) {
        toast(errorText(error), 'error')
        return false
      }
    },
    deleteCategory: async (id) => {
      try {
        await promptOptimizerApi.deleteCategory(id)
        await get().refreshCategories()
        await get().refreshFavorites()
        return true
      } catch (error) {
        toast(errorText(error), 'error')
        return false
      }
    },
  }
}
