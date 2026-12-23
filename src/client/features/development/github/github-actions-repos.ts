import { useUi } from '../../../store/ui'
import { t } from '../../../lib/i18n'
import { githubApi } from './api'
import { applyBatchPatch, bump, enqueue, isCurrent, notifyFailure, stripRepoIdsFromCollections, upsertById, upsertCollectionById } from './github-store-runtime'
import type { GithubStore } from './store'
import type { GithubActionContext } from './github-actions-context'
import type { CollectionKey } from './github-store-runtime'
import type { SavedGithubRepo } from '@shared/development/github/types'

export function createGithubRepoActions(ctx: GithubActionContext): Pick<GithubStore, 'upsertRepo' | 'batchUpsertRepos' | 'deleteRepo' | 'batchDeleteRepos' | 'upsertCollection' | 'deleteCollection' | 'batchUpdateRepos'> {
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
    batchUpsertRepos: async (repos) => {
      const now = Date.now()
      const next = repos.map((repo) => ({ ...repo, updatedAt: now }))
      if (next.length === 0) return { saved: 0, failed: 0 }
      const revision = bump('repos')
      set((state) => ({ repos: next.reduce((items, repo) => upsertById(items, repo), state.repos) }))
      const chunks: SavedGithubRepo[][] = []
      for (let index = 0; index < next.length; index += 50) chunks.push(next.slice(index, index + 50))
      return enqueue('repos', async () => {
        let saved = 0
        let failed = 0
        let stale = false
        for (const chunk of chunks) {
          try {
            const stored = await githubApi.batchUpsertRepos(chunk)
            saved += stored.length
            if (isCurrent('repos', revision)) {
              set((state) => ({ repos: stored.reduce((items, repo) => upsertById(items, repo), state.repos) }))
            }
          } catch (error) {
            failed += chunk.length
            stale = true
            notifyFailure(error)
          }
        }
        if (stale && isCurrent('repos', revision)) await reconcile(['repos'])
        return { saved, failed }
      }, () => ({ saved: 0, failed: next.length }))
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
      return enqueue('repos', async () => {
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
          return true
        } catch (error) {
          notifyFailure(error)
          const pending: CollectionKey[] = []
          if (isCurrent('repos', revision)) pending.push('repos')
          if (isCurrent('collections', collectionRevision)) pending.push('collections')
          if (pending.length > 0) await reconcile(pending)
          return false
        }
      }, () => false)
    },
    batchDeleteRepos: async (ids) => {
      const removed = new Set(ids)
      if (removed.size === 0) return true
      const revision = bump('repos')
      const collectionRevision = bump('collections')
      set((state) => ({
        repos: state.repos.filter((repo) => !removed.has(repo.id)),
        collections: stripRepoIdsFromCollections(state.collections, removed),
      }))
      return enqueue('repos', async () => {
        try {
          await githubApi.batchDeleteRepos(Array.from(removed))
          return true
        } catch (error) {
          notifyFailure(error)
          const pending: CollectionKey[] = []
          if (isCurrent('repos', revision)) pending.push('repos')
          if (isCurrent('collections', collectionRevision)) pending.push('collections')
          if (pending.length > 0) await reconcile(pending)
          return false
        }
      }, () => false)
    },
    upsertCollection: async (collection) => {
      const next = { ...collection, updatedAt: Date.now() }
      const revision = bump('collections')
      set((state) => ({ collections: upsertCollectionById(state.collections, next) }))
      return enqueue('collections', async () => {
        try {
          const saved = await githubApi.upsertCollection(next)
          if (isCurrent('collections', revision)) {
            set((state) => ({ collections: upsertCollectionById(state.collections, saved) }))
          }
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('collections', revision)) await reconcile(['collections'])
          return false
        }
      }, () => false)
    },
    deleteCollection: async (id) => {
      const revision = bump('collections')
      set((state) => ({ collections: state.collections.filter((collection) => collection.id !== id) }))
      return enqueue('collections', async () => {
        try {
          await githubApi.deleteCollection(id)
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('collections', revision)) await reconcile(['collections'])
          return false
        }
      }, () => false)
    },
    batchUpdateRepos: async (ids, patch) => {
      const targets = new Set(ids)
      if (targets.size === 0) return true
      const revision = bump('repos')
      set((state) => ({
        repos: state.repos.map((repo) => (targets.has(repo.id) ? applyBatchPatch(repo, patch) : repo)),
      }))
      return enqueue('repos', async () => {
        try {
          await githubApi.batchUpdateRepos(Array.from(targets), patch)
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('repos', revision)) await reconcile(['repos'])
          return false
        }
      }, () => false)
    },
  }
}