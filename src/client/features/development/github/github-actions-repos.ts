
import { useUi } from '../../../store/ui'
import { t } from '../../../lib/i18n'
import { githubApi } from './api'
import { applyBatchPatch, bump, enqueue, isCurrent, notifyFailure, stripRepoIdsFromCollections, upsertById, upsertCollectionById } from './github-store-runtime'
import type { GithubStore } from './store'
import type { GithubActionContext } from './github-actions-context'
import type { CollectionKey } from './github-store-runtime'

export function createGithubRepoActions(ctx: GithubActionContext): Pick<GithubStore, 'upsertRepo' | 'deleteRepo' | 'batchDeleteRepos' | 'upsertCollection' | 'deleteCollection' | 'batchUpdateRepos'> {
  const { set, get, reconcile } = ctx
  return {
    upsertRepo: async (repo) => {
      const next = { ...repo, updatedAt: Date.now() }
      const revision = bump('repos')
      set((state) => ({ repos: upsertById(state.repos, next) }))
      return enqueue('repos', async () => {
        try {
          const saved = await githubApi.upsertRepo(next)
          if (isCurrent('repos', revision)) set((state) => ({ repos: upsertById(state.repos, saved) }))
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('repos', revision)) await reconcile(['repos'])
          return false
        }
      }, () => false)
    },
    deleteRepo: async (id) => {
      const removed = get().repos.find((repo) => repo.id === id) ?? null
      const boundCollections = get().collections.filter((collection) => collection.repoIds.includes(id))
      const revision = bump('repos')
      const collectionRevision = bump('collections')
      set((state) => ({
        repos: state.repos.filter((repo) => repo.id !== id),
        collections: stripRepoIdsFromCollections(state.collections, new Set([id])),
      }))
      await enqueue('repos', async () => {
        try {
          await githubApi.deleteRepo(id)
          if (removed) {
            const restore = removed
            const restoreCollections = boundCollections
            useUi.getState().toast({
              title: t('development.github.repos.deleted'),
              duration: 8000,
              action: {
                label: t('development.github.common.undo'),
                run: () => {
                  void get().upsertRepo(restore)
                  for (const collection of restoreCollections) void get().upsertCollection(collection)
                },
              },
            })
          }
        } catch (error) {
          notifyFailure(error)
          const pending: CollectionKey[] = []
          if (isCurrent('repos', revision)) pending.push('repos')
          if (isCurrent('collections', collectionRevision)) pending.push('collections')
          if (pending.length > 0) await reconcile(pending)
        }
      })
    },
    batchDeleteRepos: async (ids) => {
      const removed = new Set(ids)
      if (removed.size === 0) return
      const revision = bump('repos')
      const collectionRevision = bump('collections')
      set((state) => ({
        repos: state.repos.filter((repo) => !removed.has(repo.id)),
        collections: stripRepoIdsFromCollections(state.collections, removed),
      }))
      await enqueue('repos', async () => {
        try {
          await githubApi.batchDeleteRepos(Array.from(removed))
        } catch (error) {
          notifyFailure(error)
          const pending: CollectionKey[] = []
          if (isCurrent('repos', revision)) pending.push('repos')
          if (isCurrent('collections', collectionRevision)) pending.push('collections')
          if (pending.length > 0) await reconcile(pending)
        }
      })
    },
    upsertCollection: async (collection) => {
      const next = { ...collection, updatedAt: Date.now() }
      const revision = bump('collections')
      set((state) => ({ collections: upsertCollectionById(state.collections, next) }))
      await enqueue('collections', async () => {
        try {
          const saved = await githubApi.upsertCollection(next)
          if (isCurrent('collections', revision)) {
            set((state) => ({ collections: upsertCollectionById(state.collections, saved) }))
          }
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('collections', revision)) await reconcile(['collections'])
        }
      })
    },
    deleteCollection: async (id) => {
      const revision = bump('collections')
      set((state) => ({ collections: state.collections.filter((collection) => collection.id !== id) }))
      await enqueue('collections', async () => {
        try {
          await githubApi.deleteCollection(id)
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('collections', revision)) await reconcile(['collections'])
        }
      })
    },
    batchUpdateRepos: async (ids, patch) => {
      const targets = new Set(ids)
      if (targets.size === 0) return
      const revision = bump('repos')
      set((state) => ({
        repos: state.repos.map((repo) => (targets.has(repo.id) ? applyBatchPatch(repo, patch) : repo)),
      }))
      await enqueue('repos', async () => {
        try {
          await githubApi.batchUpdateRepos(Array.from(targets), patch)
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('repos', revision)) await reconcile(['repos'])
        }
      })
    },
  }
}
