/** The GitHub client store: cached collections, optimistic writes and session-scoped resets. */
import { create } from 'zustand'
import type {
  GistBatchPatch,
  GistMetaPatch,
  GithubAccountView,
  GithubAppsCheckResult,
  GithubCapabilities,
  GithubDeviceFlowPoll,
  GithubCollection,
  GithubMirrorProbeResult,
  GithubMirrorSource,
  GithubPreferences,
  GithubTag,
  GithubTrackedApp,
  RepoBatchPatch,
  SavedGist,
  SavedGithubRepo,
} from '@shared/development/github/types'
import { clearGithubCache, setGithubCacheUserId } from './cache'
import { loadActiveAccountId, clearGithubSessionStorage } from './prefs'
import { useSession } from '../../../store/session'
import { reconcileGithubCollections } from './github-store-sync'
import { DEFAULT_CAPABILITIES, resetGithubRuntime, type CollectionKey } from './github-store-runtime'
import { createGithubLoadActions } from './github-actions-load'
import { createGithubTagActions } from './github-actions-tags'
import { createGithubRepoActions } from './github-actions-repos'
import { createGithubGistActions } from './github-actions-gists'
import { createGithubAccountActions } from './github-actions-accounts'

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
  preferences: GithubPreferences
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
  upsertTag: (tag: GithubTag) => Promise<boolean>
  deleteTag: (id: string) => Promise<boolean>
  upsertGistTag: (tag: GithubTag) => Promise<boolean>
  deleteGistTag: (id: string) => Promise<boolean>
  upsertRepo: (repo: SavedGithubRepo) => Promise<boolean>
  batchUpsertRepos: (repos: SavedGithubRepo[]) => Promise<{ saved: number; failed: number }>
  deleteRepo: (id: string) => Promise<boolean>
  batchDeleteRepos: (ids: string[]) => Promise<boolean>
  batchUpdateRepos: (ids: string[], patch: RepoBatchPatch) => Promise<boolean>
  upsertCollection: (collection: GithubCollection) => Promise<boolean>
  deleteCollection: (id: string) => Promise<boolean>
  upsertGist: (gist: SavedGist) => Promise<boolean>
  patchGist: (id: string, patch: GistMetaPatch) => Promise<boolean>
  deleteGist: (id: string) => Promise<boolean>
  batchDeleteGists: (ids: string[]) => Promise<boolean>
  batchUpdateGists: (ids: string[], patch: GistBatchPatch) => Promise<boolean>
  saveMirrors: (mirrors: GithubMirrorSource[]) => Promise<boolean>
  probeMirrors: (mirrors: readonly GithubMirrorSource[]) => Promise<GithubMirrorProbeResult[]>
  addAccount: (token: string) => Promise<GithubAccountView>
  pollDeviceAccount: (deviceCode: string) => Promise<GithubDeviceFlowPoll>
  deleteAccount: (id: string) => Promise<void>
  setActiveAccount: (id: string | null) => void
  upsertApp: (app: GithubTrackedApp) => Promise<void>
  deleteApp: (id: string) => Promise<void>
  checkApps: (ids: string[]) => Promise<GithubAppsCheckResult>
  savePreferences: (patch: Partial<GithubPreferences>) => Promise<boolean>
}

export const useGithubStore = create<GithubStore>((set, get) => {
  const reconcile = (collections: readonly CollectionKey[]) => reconcileGithubCollections(set, collections)
  const context = { set, get, reconcile }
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
    preferences: { autoCheckEnabled: true },
    activeAccountId: loadActiveAccountId(),
    capabilities: DEFAULT_CAPABILITIES,
    repoTotal: 0,
    gistTotal: 0,
    truncatedRepos: false,
    truncatedGists: false,
    ...createGithubLoadActions(context),
    ...createGithubTagActions(context),
    ...createGithubRepoActions(context),
    ...createGithubGistActions(context),
    ...createGithubAccountActions(context),
  }
})

export function clearGithubSessionState(): void {
  resetGithubRuntime()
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
    preferences: { autoCheckEnabled: true },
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
