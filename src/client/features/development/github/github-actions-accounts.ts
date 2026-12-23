
import { githubApi } from './api'
import { clearGithubCache } from './cache'
import { saveActiveAccountId } from './prefs'
import { GithubSessionChangedError, bump, enqueue, isCurrent, notifyFailure, upsertById } from './github-store-runtime'
import type { GithubStore } from './store'
import type { GithubActionContext } from './github-actions-context'

export function createGithubAccountActions(ctx: GithubActionContext): Pick<GithubStore, 'probeMirrors' | 'saveMirrors' | 'addAccount' | 'pollDeviceAccount' | 'deleteAccount' | 'setActiveAccount' | 'upsertApp' | 'deleteApp' | 'checkApps' | 'savePreferences'> {
  const { set, get, reconcile } = ctx
  return {
    probeMirrors: async (mirrors) => {
      return await githubApi.probeMirrors(mirrors.map((mirror) => ({ id: mirror.id, url: mirror.url })))
    },
    saveMirrors: async (mirrors) => {
      const next = mirrors.map((mirror) => ({ ...mirror }))
      const revision = bump('mirrors')
      set({ mirrors: next })
      return enqueue('mirrors', async () => {
        try {
          const saved = await githubApi.saveMirrors(next)
          if (isCurrent('mirrors', revision)) set({ mirrors: saved })
          clearGithubCache()
          return true
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('mirrors', revision)) await reconcile(['mirrors'])
          return false
        }
      }, () => false)
    },
    addAccount: async (token) => {
      const revision = bump('accounts')
      return enqueue('accounts', async () => {
        try {
          const account = await githubApi.addAccount(token.trim())
          if (isCurrent('accounts', revision)) {
            set((state) => {
              const existing = state.accounts.find((entry) => entry.id === account.id || entry.username === account.username)
              const accounts = existing
                ? state.accounts.map((entry) => (entry.id === existing.id ? account : entry))
                : [...state.accounts, account]
              return { accounts }
            })
          }
          if (!get().activeAccountId) get().setActiveAccount(account.id)
          clearGithubCache()
          return account
        } catch (error) {
          if (isCurrent('accounts', revision)) await reconcile(['accounts'])
          throw error
        }
      }, () => {
        throw new GithubSessionChangedError()
      })
    },
    pollDeviceAccount: async (deviceCode) => {
      const revision = bump('accounts')
      return await enqueue('accounts', async () => {
        const result = await githubApi.devicePoll(deviceCode)
        if (result.account && isCurrent('accounts', revision)) {
          const account = result.account
          set((state) => {
            const existing = state.accounts.find((entry) => entry.id === account.id || entry.username === account.username)
            const accounts = existing
              ? state.accounts.map((entry) => (entry.id === existing.id ? account : entry))
              : [...state.accounts, account]
            return { accounts }
          })
          if (!get().activeAccountId) get().setActiveAccount(account.id)
          clearGithubCache()
        }
        return result
      }, () => {
        throw new GithubSessionChangedError()
      })
    },
    deleteAccount: async (id) => {
      const revision = bump('accounts')
      set((state) => ({ accounts: state.accounts.filter((account) => account.id !== id) }))
      if (get().activeAccountId === id) {
        get().setActiveAccount(get().accounts[0]?.id ?? null)
      }
      await enqueue('accounts', async () => {
        try {
          await githubApi.deleteAccount(id)
          clearGithubCache()
        } catch (error) {
          if (isCurrent('accounts', revision)) await reconcile(['accounts'])
          throw error
        }
      })
    },
    setActiveAccount: (id) => {
      set({ activeAccountId: id })
      saveActiveAccountId(id)
      clearGithubCache()
    },
    upsertApp: async (app) => {
      const next = { ...app, updatedAt: Date.now() }
      const revision = bump('apps')
      set((state) => ({ apps: upsertById(state.apps, next) }))
      await enqueue('apps', async () => {
        try {
          const saved = await githubApi.upsertApp(next)
          if (isCurrent('apps', revision)) set((state) => ({ apps: upsertById(state.apps, saved) }))
        } catch (error) {
          if (isCurrent('apps', revision)) await reconcile(['apps'])
          throw error
        }
      })
    },
    deleteApp: async (id) => {
      const revision = bump('apps')
      set((state) => ({ apps: state.apps.filter((app) => app.id !== id) }))
      await enqueue('apps', async () => {
        try {
          await githubApi.deleteApp(id)
        } catch (error) {
          if (isCurrent('apps', revision)) await reconcile(['apps'])
          throw error
        }
      })
    },
    savePreferences: async (patch) => {
      const previous = get().preferences
      const next = { ...previous, ...patch }
      const revision = bump('apps')
      set({ preferences: next })
      try {
        const saved = await githubApi.savePreferences(next)
        if (isCurrent('apps', revision)) set({ preferences: saved })
        return true
      } catch (error) {
        notifyFailure(error)
        if (isCurrent('apps', revision)) set({ preferences: previous })
        return false
      }
    },
    checkApps: async (ids) => {
      const revision = bump('apps')
      return enqueue('apps', async () => {
        const result = await githubApi.checkApps(ids)
        if (isCurrent('apps', revision)) {
          set((state) => {
            const byId = new Map(state.apps.map((app) => [app.id, app]))
            for (const app of result.apps) byId.set(app.id, app)
            return { apps: Array.from(byId.values()) }
          })
        }
        return result
      }, () => {
        throw new GithubSessionChangedError()
      })
    },
  }
}
