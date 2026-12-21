/** Collection reconciliation for the GitHub client store. */
import { githubApi } from './api'
import { saveActiveAccountId } from './prefs'
import { notifyFailure, type CollectionKey } from './github-store-runtime'
import type { GithubStore } from './store'

type GithubActionSet = (partial: Partial<GithubStore> | ((state: GithubStore) => Partial<GithubStore>)) => void

  export const reloadGithubCollection = async (set: GithubActionSet, collection: CollectionKey): Promise<void> => {
    switch (collection) {
      case 'tags':
        set({ tags: await githubApi.listTags() })
        return
      case 'repos':
        set({ repos: await githubApi.listRepos() })
        return
      case 'collections':
        set({ collections: await githubApi.listCollections() })
        return
      case 'gistTags':
        set({ gistTags: await githubApi.listGistTags() })
        return
      case 'gists':
        set({ gists: await githubApi.listGists() })
        return
      case 'mirrors':
        set({ mirrors: await githubApi.getMirrors() })
        return
      case 'accounts': {
        const accounts = await githubApi.getAccounts()
        set((state) => {
          const activeAccountId = accounts.some((account) => account.id === state.activeAccountId)
            ? state.activeAccountId
            : accounts[0]?.id ?? null
          if (activeAccountId !== state.activeAccountId) saveActiveAccountId(activeAccountId)
          return { accounts, activeAccountId }
        })
        return
      }
      case 'apps':
        set({ apps: await githubApi.listApps() })
        return
    }
  }

  export const reconcileGithubCollections = async (set: GithubActionSet, collections: readonly CollectionKey[]): Promise<void> => {
    const results = await Promise.allSettled(collections.map((collection) => reloadGithubCollection(set, collection)))
    const failed = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failed.length === 0) return
    console.warn('[inkstone] GitHub collection reconciliation failed', failed.map((result) => result.reason))
    notifyFailure(failed[0]!.reason)
  }
