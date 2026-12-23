import { githubApi } from './api'
import { collectTagDescendants } from './lib/tags'
import { bump, enqueue, isCurrent, notifyFailure, stripTags, upsertById } from './github-store-runtime'
import type { GithubStore } from './store'
import type { GithubActionContext } from './github-actions-context'
import type { CollectionKey } from './github-store-runtime'

export function createGithubTagActions(ctx: GithubActionContext): Pick<GithubStore, 'upsertTag' | 'deleteTag' | 'upsertGistTag' | 'deleteGistTag'> {
  const { set, get, reconcile } = ctx
  return {
    upsertTag: async (tag) => {
      const next = { ...tag, updatedAt: Date.now() }
      const revision = bump('tags')
      set((state) => ({ tags: upsertById(state.tags, next) }))
      return enqueue('tags', async () => {
        try {
          const saved = await githubApi.upsertTag(next)
          if (isCurrent('tags', revision)) set((state) => ({ tags: upsertById(state.tags, saved) }))
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('tags', revision)) await reconcile(['tags'])
          return false
        }
      }, () => false)
    },
    deleteTag: async (id) => {
      const removed = new Set(collectTagDescendants(get().tags, id))
      const tagRevision = bump('tags')
      const repoRevision = bump('repos')
      set((state) => ({
        tags: state.tags.filter((tag) => !removed.has(tag.id)),
        repos: stripTags(state.repos, removed),
      }))
      return enqueue('tags', async () => {
        try {
          await githubApi.deleteTag(id)
          return true
        } catch (error) {
          notifyFailure(error)
          const pending: CollectionKey[] = []
          if (isCurrent('tags', tagRevision)) pending.push('tags')
          if (isCurrent('repos', repoRevision)) pending.push('repos')
          if (pending.length > 0) await reconcile(pending)
          return false
        }
      }, () => false)
    },
    upsertGistTag: async (tag) => {
      const next = { ...tag, updatedAt: Date.now() }
      const revision = bump('gistTags')
      set((state) => ({ gistTags: upsertById(state.gistTags, next) }))
      return enqueue('gistTags', async () => {
        try {
          const saved = await githubApi.upsertGistTag(next)
          if (isCurrent('gistTags', revision)) set((state) => ({ gistTags: upsertById(state.gistTags, saved) }))
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gistTags', revision)) await reconcile(['gistTags'])
          return false
        }
      }, () => false)
    },
    deleteGistTag: async (id) => {
      const removed = new Set(collectTagDescendants(get().gistTags, id))
      const tagRevision = bump('gistTags')
      const gistRevision = bump('gists')
      set((state) => ({
        gistTags: state.gistTags.filter((tag) => !removed.has(tag.id)),
        gists: stripTags(state.gists, removed),
      }))
      return enqueue('gistTags', async () => {
        try {
          await githubApi.deleteGistTag(id)
          return true
        } catch (error) {
          notifyFailure(error)
          const pending: CollectionKey[] = []
          if (isCurrent('gistTags', tagRevision)) pending.push('gistTags')
          if (isCurrent('gists', gistRevision)) pending.push('gists')
          if (pending.length > 0) await reconcile(pending)
          return false
        }
      }, () => false)
    },
  }
}