const FAVORITE_SEARCH_DEBOUNCE_MS = 250
let favoriteSearchTimer: ReturnType<typeof setTimeout> | null = null
let favoritesSequence = 0
const FAVORITE_PAGE_SIZE = 60

import { promptOptimizerApi } from './api'
import { t } from '../../../lib/i18n'
import { errorText, toast } from './prompt-optimizer-store-support'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import type { PromptOptimizerState } from './store'

export function createPromptOptimizerFavoriteActions(ctx: PromptOptimizerActionContext): Pick<PromptOptimizerState, 'setFavoriteSearch' | 'setFavoriteCategory' | 'setFavoriteTag' | 'refreshFavorites' | 'loadMoreFavorites' | 'saveFavorite' | 'deleteFavorite' | 'refreshCategories' | 'saveCategory' | 'deleteCategory'> {
  const { set, get } = ctx
  return {
    setFavoriteSearch: async (search) => {
      set({ favoriteSearch: search })
      if (favoriteSearchTimer) clearTimeout(favoriteSearchTimer)
      favoriteSearchTimer = setTimeout(() => {
        favoriteSearchTimer = null
        void get().refreshFavorites()
      }, FAVORITE_SEARCH_DEBOUNCE_MS)
    },
    setFavoriteCategory: async (category) => {
      if (favoriteSearchTimer) {
        clearTimeout(favoriteSearchTimer)
        favoriteSearchTimer = null
      }
      set({ favoriteCategory: category })
      await get().refreshFavorites()
    },
    setFavoriteTag: async (tag) => {
      if (favoriteSearchTimer) {
        clearTimeout(favoriteSearchTimer)
        favoriteSearchTimer = null
      }
      set({ favoriteTag: tag })
      await get().refreshFavorites()
    },
    refreshFavorites: async () => {
      const sequence = ++favoritesSequence
      try {
        const favorites = await promptOptimizerApi.favorites({
          search: get().favoriteSearch,
          category: get().favoriteCategory,
          tag: get().favoriteTag,
          limit: FAVORITE_PAGE_SIZE,
          offset: 0,
        })
        if (sequence !== favoritesSequence) return
        set({ favorites, favoritesHasMore: favorites.length >= FAVORITE_PAGE_SIZE })
      } catch (error) {
        if (sequence === favoritesSequence) toast(errorText(error), 'error')
      }
    },
    loadMoreFavorites: async () => {
      const state = get()
      if (!state.favoritesHasMore) return
      const sequence = ++favoritesSequence
      const offset = state.favorites.length
      try {
        const next = await promptOptimizerApi.favorites({
          search: state.favoriteSearch,
          category: state.favoriteCategory,
          tag: state.favoriteTag,
          limit: FAVORITE_PAGE_SIZE,
          offset,
        })
        if (sequence !== favoritesSequence) return
        const seen = new Set(get().favorites.map((item) => item.id))
        const merged = [...get().favorites, ...next.filter((item) => !seen.has(item.id))]
        set({ favorites: merged, favoritesHasMore: next.length >= FAVORITE_PAGE_SIZE })
      } catch (error) {
        if (sequence === favoritesSequence) toast(errorText(error), 'error')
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
