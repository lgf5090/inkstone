import { useUi } from '../../../store/ui'
import { t } from '../../../lib/i18n'
import { githubApi } from './api'
import { applyBatchPatch, applyGistMeta, bump, enqueue, isCurrent, notifyFailure, upsertById } from './github-store-runtime'
import type { GithubStore } from './store'
import type { GithubActionContext } from './github-actions-context'

export function createGithubGistActions(ctx: GithubActionContext): Pick<GithubStore, 'upsertGist' | 'deleteGist' | 'patchGist' | 'batchDeleteGists' | 'batchUpdateGists'> {
  const { set, get, reconcile } = ctx
  return {
    upsertGist: async (gist) => {
      const next = { ...gist, updatedAt: Date.now() }
      const revision = bump('gists')
      set((state) => ({ gists: upsertById(state.gists, next) }))
      return enqueue('gists', async () => {
        try {
          const saved = await githubApi.upsertGist(next)
          if (isCurrent('gists', revision)) set((state) => ({ gists: upsertById(state.gists, saved) }))
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gists', revision)) await reconcile(['gists'])
          return false
        }
      }, () => false)
    },
    deleteGist: async (id) => {
      const removed = get().gists.find((gist) => gist.id === id) ?? null
      const revision = bump('gists')
      set((state) => ({ gists: state.gists.filter((gist) => gist.id !== id) }))
      return enqueue('gists', async () => {
        try {
          await githubApi.deleteGist(id)
          if (removed) {
            const restore = removed
            useUi.getState().toast({
              title: t('development.github.gists.deleted'),
              duration: 8000,
              action: {
                label: t('development.github.common.undo'),
                run: () => { void get().upsertGist(restore) },
              },
            })
          }
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gists', revision)) await reconcile(['gists'])
          return false
        }
      }, () => false)
    },
    patchGist: async (id, patch) => {
      const revision = bump('gists')
      set((state) => ({ gists: state.gists.map((gist) => (gist.id === id ? applyGistMeta(gist, patch) : gist)) }))
      return enqueue('gists', async () => {
        try {
          const saved = await githubApi.patchSavedGist(id, patch)
          if (isCurrent('gists', revision)) {
            set((state) => ({
              gists: state.gists.map((gist) =>
                gist.id === id ? { ...applyGistMeta(gist, patch), updatedAt: saved.updatedAt } : gist,
              ),
            }))
          }
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gists', revision)) await reconcile(['gists'])
          return false
        }
      }, () => false)
    },
    batchDeleteGists: async (ids) => {
      const removed = new Set(ids)
      if (removed.size === 0) return true
      const revision = bump('gists')
      set((state) => ({ gists: state.gists.filter((gist) => !removed.has(gist.id)) }))
      return enqueue('gists', async () => {
        try {
          await githubApi.batchDeleteGists(Array.from(removed))
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gists', revision)) await reconcile(['gists'])
          return false
        }
      }, () => false)
    },
    batchUpdateGists: async (ids, patch) => {
      const targets = new Set(ids)
      if (targets.size === 0) return true
      const revision = bump('gists')
      set((state) => ({
        gists: state.gists.map((gist) => (targets.has(gist.id) ? applyBatchPatch(gist, patch) : gist)),
      }))
      return enqueue('gists', async () => {
        try {
          await githubApi.batchUpdateGists(Array.from(targets), patch)
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gists', revision)) await reconcile(['gists'])
          return false
        }
      }, () => false)
    },
  }
}