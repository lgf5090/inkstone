import { create } from 'zustand'
import type {
  GistBatchPatch,
  GistMetaPatch,
  GithubAccountView,
  GithubAppsCheckResult,
  GithubBootstrap,
  GithubCapabilities,
  GithubCollection,
  GithubMirrorProbeResult,
  GithubMirrorSource,
  GithubTag,
  GithubTrackedApp,
  RepoBatchPatch,
  SavedGist,
  SavedGithubRepo,
} from '@shared/development/github/types'
import { useUi } from '../../../store/ui'
import { useSession } from '../../../store/session'
import { t } from '../../../lib/i18n'
import { githubApi } from './api'
import { clearGithubCache, setGithubCacheUserId } from './cache'
import { collectTagDescendants } from './lib/tags'
import { clearGithubSessionStorage, loadActiveAccountId, saveActiveAccountId } from './prefs'

export type GithubLoadStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface GithubStore {
  status: GithubLoadStatus
  error: string | null
  tags: GithubTag[]
  repos: SavedGithubRepo[]
  collections: GithubCollection[]
  gistTags: GithubTag[]
  gists: SavedGist[]
  mirrors: GithubMirrorSource[]
  accounts: GithubAccountView[]
  apps: GithubTrackedApp[]
  activeAccountId: string | null
  capabilities: GithubCapabilities
  repoTotal: number
  gistTotal: number
  truncatedRepos: boolean
  truncatedGists: boolean
  load: () => Promise<void>
  refresh: () => Promise<void>
  loadAllRepos: () => Promise<void>
  loadAllGists: () => Promise<void>
  upsertTag: (tag: GithubTag) => Promise<void>
  deleteTag: (id: string) => Promise<void>
  upsertGistTag: (tag: GithubTag) => Promise<void>
  deleteGistTag: (id: string) => Promise<void>
  upsertRepo: (repo: SavedGithubRepo) => Promise<boolean>
  deleteRepo: (id: string) => Promise<void>
  batchDeleteRepos: (ids: string[]) => Promise<void>
  batchUpdateRepos: (ids: string[], patch: RepoBatchPatch) => Promise<void>
  upsertCollection: (collection: GithubCollection) => Promise<void>
  deleteCollection: (id: string) => Promise<void>
  upsertGist: (gist: SavedGist) => Promise<void>
  patchGist: (id: string, patch: GistMetaPatch) => Promise<void>
  deleteGist: (id: string) => Promise<void>
  batchDeleteGists: (ids: string[]) => Promise<void>
  batchUpdateGists: (ids: string[], patch: GistBatchPatch) => Promise<void>
  saveMirrors: (mirrors: GithubMirrorSource[]) => Promise<void>
  probeMirrors: (mirrors: readonly GithubMirrorSource[]) => Promise<GithubMirrorProbeResult[]>
  addAccount: (token: string) => Promise<GithubAccountView>
  deleteAccount: (id: string) => Promise<void>
  setActiveAccount: (id: string | null) => void
  upsertApp: (app: GithubTrackedApp) => Promise<void>
  deleteApp: (id: string) => Promise<void>
  checkApps: (ids: string[]) => Promise<GithubAppsCheckResult>
}

type CollectionKey = 'tags' | 'repos' | 'collections' | 'gistTags' | 'gists' | 'mirrors' | 'accounts' | 'apps'

const COLLECTION_KEYS: readonly CollectionKey[] = ['tags', 'repos', 'collections', 'gistTags', 'gists', 'mirrors', 'accounts', 'apps']
const DEFAULT_CAPABILITIES: GithubCapabilities = { exports: false }
const MAX_LOAD_PAGES = 50
const writeQueues = new Map<string, Promise<void>>()
const revisions = new Map<CollectionKey, number>()
let revisionSequence = 0
let writeEpoch = 0
let loadPromise: Promise<void> | null = null
let bootstrapSequence = 0

class GithubSessionChangedError extends Error {}

function bump(collection: CollectionKey): number {
  revisionSequence += 1
  revisions.set(collection, revisionSequence)
  return revisionSequence
}

function isCurrent(collection: CollectionKey, revision: number): boolean {
  return revisions.get(collection) === revision
}

function enqueue<T>(key: string, task: () => Promise<T>, onStale?: () => T): Promise<T> {
  const epoch = writeEpoch
  const run = (): Promise<T> => {
    if (epoch !== writeEpoch) {
      return onStale ? Promise.resolve().then(onStale) : Promise.resolve(undefined as T)
    }
    return task()
  }
  const previous = writeQueues.get(key) ?? Promise.resolve()
  const next = previous.then(run, run)
  const tracked = next.then(() => undefined, (error) => {
    if (!(error instanceof GithubSessionChangedError)) console.warn('[inkstone] GitHub write queue failed:', error)
  })
  writeQueues.set(key, tracked)
  void tracked.finally(() => {
    if (writeQueues.get(key) === tracked) writeQueues.delete(key)
  })
  return next
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function notifyFailure(error: unknown): void {
  if (error instanceof GithubSessionChangedError) return
  const description = errorText(error)
  useUi.getState().toast({
    title: t('development.github.errors.unknown'),
    ...(description ? { description } : {}),
    tone: 'danger',
  })
}

function upsertById<T extends { id: string }>(items: readonly T[], item: T): T[] {
  const present = items.some((entry) => entry.id === item.id)
  if (!present) return [item, ...items]
  return items.map((entry) => (entry.id === item.id ? item : entry))
}

function upsertCollectionById(items: readonly GithubCollection[], item: GithubCollection): GithubCollection[] {
  const present = items.some((entry) => entry.id === item.id)
  if (!present) return [...items, item]
  return items.map((entry) => (entry.id === item.id ? item : entry))
}

function stripRepoIdsFromCollections(
  collections: readonly GithubCollection[],
  removed: ReadonlySet<string>,
): GithubCollection[] {
  let changed = false
  const next = collections.map((collection) => {
    if (!collection.repoIds.some((id) => removed.has(id))) return collection
    changed = true
    return { ...collection, repoIds: collection.repoIds.filter((id) => !removed.has(id)) }
  })
  return changed ? next : [...collections]
}

function stripTags<T extends { tagIds: string[]; updatedAt: number }>(
  items: readonly T[],
  removed: ReadonlySet<string>,
): T[] {
  return items.map((item) => {
    if (!item.tagIds.some((tagId) => removed.has(tagId))) return item
    return {
      ...item,
      tagIds: item.tagIds.filter((tagId) => !removed.has(tagId)),
      updatedAt: Date.now(),
    }
  })
}

function applyBatchPatch<T extends { pinned: boolean; favorited: boolean; tagIds: string[]; updatedAt: number }>(
  item: T,
  patch: GistBatchPatch | RepoBatchPatch,
): T {
  const next = { ...item }
  if (patch.pinned !== undefined) next.pinned = patch.pinned
  if (patch.favorited !== undefined) next.favorited = patch.favorited
  if (patch.addTagIds?.length) next.tagIds = [...new Set([...next.tagIds, ...patch.addTagIds])]
  if (patch.removeTagIds?.length) {
    const removed = new Set(patch.removeTagIds)
    next.tagIds = next.tagIds.filter((tagId) => !removed.has(tagId))
  }
  next.updatedAt = Date.now()
  return next
}

function applyGistMeta(gist: SavedGist, patch: GistMetaPatch): SavedGist {
  const next = { ...gist }
  if (patch.description !== undefined) next.description = patch.description
  if (patch.tagIds !== undefined) next.tagIds = patch.tagIds
  if (patch.pinned !== undefined) next.pinned = patch.pinned
  if (patch.favorited !== undefined) next.favorited = patch.favorited
  if (patch.notes !== undefined) next.notes = patch.notes
  next.updatedAt = Date.now()
  return next
}

export const useGithubStore = create<GithubStore>((set, get) => {
  const reloadCollection = async (collection: CollectionKey): Promise<void> => {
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

  const reconcile = async (collections: readonly CollectionKey[]): Promise<void> => {
    const results = await Promise.allSettled(collections.map(reloadCollection))
    const failed = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failed.length === 0) return
    console.warn('[inkstone] GitHub collection reconciliation failed', failed.map((result) => result.reason))
    notifyFailure(failed[0]!.reason)
  }

  const applyBootstrap = (data: GithubBootstrap, sequence: number): void => {
    if (sequence !== bootstrapSequence) return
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
      activeAccountId,
      capabilities: { exports: data.capabilities?.exports === true },
      repoTotal: data.counts?.repos ?? (data.repos ?? []).length,
      gistTotal: data.counts?.gists ?? (data.gists ?? []).length,
      truncatedRepos: data.truncated?.repos === true,
      truncatedGists: data.truncated?.gists === true,
    })
  }

  const runBootstrap = async (quiet = false): Promise<void> => {
    const sequence = ++bootstrapSequence
    if (!quiet) set({ status: 'loading', error: null })
    try {
      applyBootstrap(await githubApi.bootstrap(), sequence)
    } catch (error) {
      if (sequence !== bootstrapSequence) return
      if (quiet) {
        notifyFailure(error)
        return
      }
      set({ status: 'error', error: errorText(error) })
    }
  }

  return {
    status: 'idle',
    error: null,
    tags: [],
    repos: [],
    collections: [],
    gistTags: [],
    gists: [],
    mirrors: [],
    accounts: [],
    apps: [],
    activeAccountId: loadActiveAccountId(),
    capabilities: DEFAULT_CAPABILITIES,
    repoTotal: 0,
    gistTotal: 0,
    truncatedRepos: false,
    truncatedGists: false,

    load: async () => {
      if (get().status === 'ready') return
      if (loadPromise) return loadPromise
      const pending = runBootstrap().finally(() => {
        if (loadPromise === pending) loadPromise = null
      })
      loadPromise = pending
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

    upsertGist: async (gist) => {
      const next = { ...gist, updatedAt: Date.now() }
      const revision = bump('gists')
      set((state) => ({ gists: upsertById(state.gists, next) }))
      await enqueue('gists', async () => {
        try {
          const saved = await githubApi.upsertGist(next)
          if (isCurrent('gists', revision)) set((state) => ({ gists: upsertById(state.gists, saved) }))
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gists', revision)) await reconcile(['gists'])
        }
      })
    },

    deleteGist: async (id) => {
      const removed = get().gists.find((gist) => gist.id === id) ?? null
      const revision = bump('gists')
      set((state) => ({ gists: state.gists.filter((gist) => gist.id !== id) }))
      await enqueue('gists', async () => {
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
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gists', revision)) await reconcile(['gists'])
        }
      })
    },

    patchGist: async (id, patch) => {
      const revision = bump('gists')
      set((state) => ({ gists: state.gists.map((gist) => (gist.id === id ? applyGistMeta(gist, patch) : gist)) }))
      await enqueue('gists', async () => {
        try {
          const saved = await githubApi.patchSavedGist(id, patch)
          if (isCurrent('gists', revision)) {
            set((state) => ({
              gists: state.gists.map((gist) =>
                gist.id === id ? { ...applyGistMeta(gist, patch), updatedAt: saved.updatedAt } : gist,
              ),
            }))
          }
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gists', revision)) await reconcile(['gists'])
        }
      })
    },

    batchDeleteGists: async (ids) => {
      const removed = new Set(ids)
      if (removed.size === 0) return
      const revision = bump('gists')
      set((state) => ({ gists: state.gists.filter((gist) => !removed.has(gist.id)) }))
      await enqueue('gists', async () => {
        try {
          await githubApi.batchDeleteGists(Array.from(removed))
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gists', revision)) await reconcile(['gists'])
        }
      })
    },

    batchUpdateGists: async (ids, patch) => {
      const targets = new Set(ids)
      if (targets.size === 0) return
      const revision = bump('gists')
      set((state) => ({
        gists: state.gists.map((gist) => (targets.has(gist.id) ? applyBatchPatch(gist, patch) : gist)),
      }))
      await enqueue('gists', async () => {
        try {
          await githubApi.batchUpdateGists(Array.from(targets), patch)
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('gists', revision)) await reconcile(['gists'])
        }
      })
    },

    probeMirrors: async (mirrors) => {
      return await githubApi.probeMirrors(mirrors.map((mirror) => ({ id: mirror.id, url: mirror.url })))
    },

    saveMirrors: async (mirrors) => {
      const next = mirrors.map((mirror) => ({ ...mirror }))
      const revision = bump('mirrors')
      set({ mirrors: next })
      await enqueue('mirrors', async () => {
        try {
          const saved = await githubApi.saveMirrors(next)
          if (isCurrent('mirrors', revision)) set({ mirrors: saved })
          clearGithubCache()
        } catch (error) {
          notifyFailure(error)
          if (isCurrent('mirrors', revision)) await reconcile(['mirrors'])
        }
      })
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
          notifyFailure(error)
          if (isCurrent('apps', revision)) await reconcile(['apps'])
        }
      })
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
})

export function clearGithubSessionState(): void {
  bootstrapSequence += 1
  loadPromise = null
  writeEpoch += 1
  writeQueues.clear()
  for (const collection of COLLECTION_KEYS) bump(collection)
  clearGithubCache()
  clearGithubSessionStorage()
  useGithubStore.setState({
    status: 'idle',
    error: null,
    tags: [],
    repos: [],
    collections: [],
    gistTags: [],
    gists: [],
    mirrors: [],
    accounts: [],
    apps: [],
    activeAccountId: null,
    capabilities: DEFAULT_CAPABILITIES,
    repoTotal: 0,
    gistTotal: 0,
    truncatedRepos: false,
    truncatedGists: false,
  })
}

let observedUserId: string | null | undefined

function applySessionUser(userId: string | null): void {
  if (observedUserId === undefined) {
    observedUserId = userId
    setGithubCacheUserId(userId)
    return
  }
  if (observedUserId === userId) return
  observedUserId = userId
  setGithubCacheUserId(userId)
  clearGithubSessionState()
}

if (typeof window !== 'undefined') {
  applySessionUser(useSession.getState().user?.id ?? null)
  useSession.subscribe((state, previous) => {
    const userId = state.user?.id ?? null
    if (userId !== (previous.user?.id ?? null)) applySessionUser(userId)
  })
  window.addEventListener('inkstone:session-cleared', () => {
    observedUserId = null
    setGithubCacheUserId(null)
    clearGithubSessionState()
  })
}
