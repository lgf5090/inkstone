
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
      await enqueue('tags', async () => {
        try {
          const saved = await githubApi.upsertTag(next)
          if (isCurrent('tags', revision)) set((state) => ({ tags: upsertById(state.tags, saved) }))
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('tags', revision)) await reconcile(['tags'])
        }
      })
    },
    deleteTag: async (id) => {
      const removed = new Set(collectTagDescendants(get().tags, id))
      const tagRevision = bump('tags')
      const repoRevision = bump('repos')
      set((state) => ({
        tags: state.tags.filter((tag) => !removed.has(tag.id)),
        repos: stripTags(state.repos, removed),
      }))
      await enqueue('tags', async () => {
        try {
          await githubApi.deleteTag(id)
        } catch (error) {
          notifyFailure(error)
          const pending: CollectionKey[] = []
          if (isCurrent('tags', tagRevision)) pending.push('tags')
          if (isCurrent('repos', repoRevision)) pending.push('repos')
          await reconcile(pending)
        }
      })
    },
    upsertGistTag: async (tag) => {
      const next = { ...tag, updatedAt: Date.now() }
      const revision = bump('gistTags')
      set((state) => ({ gistTags: upsertById(state.gistTags, next) }))
      await enqueue('gistTags', async () => {
        try {
          const saved = await githubApi.upsertGistTag(next)
          if (isCurrent('gistTags', revision)) set((state) => ({ gistTags: upsertById(state.gistTags, saved) }))
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gistTags', revision)) await reconcile(['gistTags'])
        }
      })
    },
    deleteGistTag: async (id) => {
      const removed = new Set(collectTagDescendants(get().gistTags, id))
      const tagRevision = bump('gistTags')
      const gistRevision = bump('gists')
      set((state) => ({
        gistTags: state.gistTags.filter((tag) => !removed.has(tag.id)),
        gists: stripTags(state.gists, removed),
      }))
      await enqueue('gistTags', async () => {
        try {
          await githubApi.deleteGistTag(id)
        } catch (error) {
          notifyFailure(error)
          const pending: CollectionKey[] = []
          if (isCurrent('gistTags', tagRevision)) pending.push('gistTags')
          if (isCurrent('gists', gistRevision)) pending.push('gists')
          await reconcile(pending)
        }
      })
    },
  }
}
