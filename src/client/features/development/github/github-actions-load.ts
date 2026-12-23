/** GitHub bootstrap, refresh and full pagination actions. */
import type { GithubBootstrap, SavedGist, SavedGithubRepo } from '@shared/development/github/types'
import { githubApi } from './api'
import { saveActiveAccountId } from './prefs'
import { COLLECTION_KEYS, MAX_LOAD_PAGES, bump, errorText, getLoadPromise, isBootstrapCurrent, isCurrent, nextBootstrapSequence, notifyFailure, setLoadPromise } from './github-store-runtime'
import type { GithubStore } from './store'
import type { GithubActionContext } from './github-actions-context'

export function createGithubLoadActions(ctx: GithubActionContext): Pick<GithubStore, 'load' | 'refresh' | 'loadAllRepos' | 'loadAllGists'> {
  const { set, get } = ctx

    const applyBootstrap = (data: GithubBootstrap, sequence: number): void => {
      if (!isBootstrapCurrent(sequence)) return
      for (const collection of COLLECTION_KEYS) bump(collection)
      const accounts = data.accounts ?? []
      const current = get().activeAccountId
      const activeAccountId = accounts.some((account) => account.id === current)
        ? current
        : accounts[0]?.id ?? null
      if (activeAccountId !== current) saveActiveAccountId(activeAccountId)
      set({
        status: 'ready',
        error: null,
        tags: data.tags ?? [],
        repos: data.repos ?? [],
        collections: data.collections ?? [],
        gistTags: data.gistTags ?? [],
        gists: data.gists ?? [],
        mirrors: data.mirrors ?? [],
        accounts,
        apps: data.apps ?? [],
        preferences: data.preferences ?? { autoCheckEnabled: true },
        activeAccountId,
        capabilities: {
          exports: data.capabilities?.exports === true,
          oauthDeviceFlow: data.capabilities?.oauthDeviceFlow === true,
        },
        repoTotal: data.counts?.repos ?? (data.repos ?? []).length,
        gistTotal: data.counts?.gists ?? (data.gists ?? []).length,
        truncatedRepos: data.truncated?.repos === true,
        truncatedGists: data.truncated?.gists === true,
      })
    }
  
    const runBootstrap = async (quiet = false): Promise<void> => {
      const sequence = nextBootstrapSequence()
      if (!quiet) set({ status: 'loading', error: null })
      try {
        applyBootstrap(await githubApi.bootstrap(), sequence)
      } catch (error) {
        if (!isBootstrapCurrent(sequence)) return
        if (quiet) {
          notifyFailure(error)
          return
        }
        set({ status: 'error', error: errorText(error) })
      }
    }

  return {
    load: async () => {
      if (get().status === 'ready') return
      const activeLoad = getLoadPromise()
      if (activeLoad) return activeLoad
      const pending = runBootstrap().finally(() => {
        if (getLoadPromise() === pending) setLoadPromise(null)
      })
      setLoadPromise(pending)
      return pending
    },
    refresh: async () => {
      await runBootstrap(true)
    },
    loadAllRepos: async () => {
      const revision = bump('repos')
      try {
        const collected: SavedGithubRepo[] = []
        let cursor: string | null = null
        for (let page = 0; page < MAX_LOAD_PAGES; page += 1) {
          const result = await githubApi.repoPage(cursor)
          collected.push(...result.repos)
          cursor = result.nextCursor
          if (!cursor) break
        }
        if (isCurrent('repos', revision)) {
          set({ repos: collected, repoTotal: collected.length, truncatedRepos: false })
        }
      } catch (error) {
        notifyFailure(error)
      }
    },
    loadAllGists: async () => {
      const revision = bump('gists')
      try {
        const collected: SavedGist[] = []
        let cursor: string | null = null
        for (let page = 0; page < MAX_LOAD_PAGES; page += 1) {
          const result = await githubApi.gistPage(cursor)
          collected.push(...result.gists)
          cursor = result.nextCursor
          if (!cursor) break
        }
        if (isCurrent('gists', revision)) {
          set({ gists: collected, gistTotal: collected.length, truncatedGists: false })
        }
      } catch (error) {
        notifyFailure(error)
      }
    },
  }
}
