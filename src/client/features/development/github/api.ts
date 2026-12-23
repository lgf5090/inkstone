import {
  GIST_REMOTE_PER_PAGE,
  type GistBatchPatch,
  type GistFile,
  type GistFilesPatch,
  type GistItem,
  type GistListResult,
  type GistMetaPatch,
  type GithubDeviceFlowPoll,
  type GithubDeviceFlowStart,
  type GithubAccountView,
  type GithubAppsCheckResult,
  type GithubBootstrap,
  type GithubCollection,
  type GithubDevProfile,
  type GithubDiscoverCategory,
  type GithubDiscoverQuery,
  type GithubDiscoverResult,
  type GithubOrder,
  type GithubPlatformFilter,
  type GithubSortKey,
  type GithubTrackedFilter,
  type GithubUpdatedRange,
  type GithubUpdateFilter,
  type GithubExportFile,
  type GithubExportFormat,
  type GithubMirrorProbeResult,
  type GithubMirrorSource,
  type GithubPreferences,
  type GithubGistRevision,
  type GithubRepo,
  type GithubRepoDetail,
  type GithubRepoFile,
  type GithubRepoDetailPart,
  type GithubRepoTree,
  type GithubSearchParams,
  type GithubSearchResult,
  type GithubTag,
  type GithubTrackedApp,
  type RepoBatchPatch,
  type SavedGist,
  type SavedGithubRepo,
} from '@shared/development/github/types'
import { request, type RequestOptions } from '../../../lib/api'
import { GITHUB_PAGE_SIZE } from '@shared/development/github/limits'

const BASE = '/api/development/github'

interface Envelope<T> {
  ok: true
  data: T
}

function readData<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return request<Envelope<T>>(`${BASE}${path}`, options).then((response) => response.data)
}

function tagBody(tag: GithubTag) {
  return {
    name: tag.name,
    color: tag.color,
    parentId: tag.parentId,
    sortOrder: tag.sortOrder,
    createdAt: tag.createdAt,
  }
}

function repoBody(repo: SavedGithubRepo) {
  return {
    fullName: repo.fullName,
    url: repo.url,
    data: repo.data,
    tagIds: repo.tagIds,
    pinned: repo.pinned,
    favorited: repo.favorited,
    notes: repo.notes,
    createdAt: repo.createdAt,
  }
}

function gistBody(gist: SavedGist) {
  return {
    description: gist.description,
    url: gist.url,
    data: gist.data,
    tagIds: gist.tagIds,
    pinned: gist.pinned,
    favorited: gist.favorited,
    notes: gist.notes,
    createdAt: gist.createdAt,
  }
}

export interface TagDeleteResult {
  removedTagIds: string[]
  updatedRepoIds: string[]
}

export interface GistTagDeleteResult {
  removedTagIds: string[]
  updatedGistIds: string[]
}

export interface CreateRemoteGistInput {
  description: string
  isPublic: boolean
  files: GistFile[]
}

export interface UpdateRemoteGistInput {
  description?: string
  files?: GistFilesPatch
}

export type RemoteGistType = 'public' | 'mine' | 'user'

export const githubApi = {
  bootstrap(signal?: AbortSignal): Promise<GithubBootstrap> {
    return readData('/bootstrap', { signal })
  },

  listTags(signal?: AbortSignal): Promise<GithubTag[]> {
    return readData<{ tags: GithubTag[] }>('/tags', { signal }).then((response) => response.tags)
  },

  upsertTag(tag: GithubTag, signal?: AbortSignal): Promise<GithubTag> {
    return readData<{ tag: GithubTag }>(`/tags/${encodeURIComponent(tag.id)}`, {
      method: 'PUT',
      body: tagBody(tag),
      signal,
    }).then((response) => response.tag)
  },

  deleteTag(id: string, signal?: AbortSignal): Promise<TagDeleteResult> {
    return readData<TagDeleteResult>(`/tags/${encodeURIComponent(id)}`, { method: 'DELETE', signal })
  },

  listRepos(signal?: AbortSignal): Promise<SavedGithubRepo[]> {
    return readData<{ repos: SavedGithubRepo[] }>('/repos', { signal }).then((response) => response.repos)
  },

  repoPage(
    after: string | null,
    limit = GITHUB_PAGE_SIZE,
    signal?: AbortSignal,
  ): Promise<{ repos: SavedGithubRepo[]; nextCursor: string | null }> {
    const query = new URLSearchParams({ limit: String(limit) })
    if (after) query.set('after', after)
    return readData(`/repos/page?${query.toString()}`, { signal })
  },

  upsertRepo(repo: SavedGithubRepo, signal?: AbortSignal): Promise<SavedGithubRepo> {
    return readData<{ repo: SavedGithubRepo }>(`/repos/${encodeURIComponent(repo.id)}`, {
      method: 'PUT',
      body: repoBody(repo),
      signal,
    }).then((response) => response.repo)
  },

  batchUpsertRepos(repos: SavedGithubRepo[], signal?: AbortSignal): Promise<SavedGithubRepo[]> {
    return readData<{ repos: SavedGithubRepo[] }>('/repos/batch-upsert', {
      method: 'POST',
      body: { repos: repos.map((repo) => ({ id: repo.id, repo: repoBody(repo) })) },
      signal,
    }).then((response) => response.repos)
  },

  deleteRepo(id: string, signal?: AbortSignal): Promise<void> {
    return request<{ ok: true }>(`${BASE}/repos/${encodeURIComponent(id)}`, { method: 'DELETE', signal })
      .then(() => undefined)
  },

  batchDeleteRepos(ids: string[], signal?: AbortSignal): Promise<{ count: number }> {
    return readData<{ count: number }>('/repos/batch-delete', { method: 'POST', body: { ids }, signal })
  },

  batchUpdateRepos(ids: string[], patch: RepoBatchPatch, signal?: AbortSignal): Promise<{ count: number }> {
    return readData<{ count: number }>('/repos/batch-update', { method: 'POST', body: { ids, patch }, signal })
  },

  listCollections(signal?: AbortSignal): Promise<GithubCollection[]> {
    return readData<{ collections: GithubCollection[] }>('/collections', { signal }).then((response) => response.collections)
  },

  upsertCollection(collection: GithubCollection, signal?: AbortSignal): Promise<GithubCollection> {
    return readData<{ collection: GithubCollection }>(`/collections/${encodeURIComponent(collection.id)}`, {
      method: 'PUT',
      body: {
        name: collection.name,
        description: collection.description,
        parentId: collection.parentId,
        repoIds: collection.repoIds,
      },
      signal,
    }).then((response) => response.collection)
  },

  deleteCollection(id: string, signal?: AbortSignal): Promise<void> {
    return request<{ ok: true }>(`${BASE}/collections/${encodeURIComponent(id)}`, { method: 'DELETE', signal })
      .then(() => undefined)
  },

  listGistTags(signal?: AbortSignal): Promise<GithubTag[]> {
    return readData<{ tags: GithubTag[] }>('/gist/tags', { signal }).then((response) => response.tags)
  },

  upsertGistTag(tag: GithubTag, signal?: AbortSignal): Promise<GithubTag> {
    return readData<{ tag: GithubTag }>(`/gist/tags/${encodeURIComponent(tag.id)}`, {
      method: 'PUT',
      body: tagBody(tag),
      signal,
    }).then((response) => response.tag)
  },

  deleteGistTag(id: string, signal?: AbortSignal): Promise<GistTagDeleteResult> {
    return readData<GistTagDeleteResult>(`/gist/tags/${encodeURIComponent(id)}`, { method: 'DELETE', signal })
  },

  listGists(signal?: AbortSignal): Promise<SavedGist[]> {
    return readData<{ gists: SavedGist[] }>('/gist/gists', { signal }).then((response) => response.gists)
  },

  gistPage(
    after: string | null,
    limit = GITHUB_PAGE_SIZE,
    signal?: AbortSignal,
  ): Promise<{ gists: SavedGist[]; nextCursor: string | null }> {
    const query = new URLSearchParams({ limit: String(limit) })
    if (after) query.set('after', after)
    return readData(`/gist/gists/page?${query.toString()}`, { signal })
  },

  upsertGist(gist: SavedGist, signal?: AbortSignal): Promise<SavedGist> {
    return readData<{ gist: SavedGist }>(`/gist/gists/${encodeURIComponent(gist.id)}`, {
      method: 'PUT',
      body: gistBody(gist),
      signal,
    }).then((response) => response.gist)
  },

  deleteGist(id: string, signal?: AbortSignal): Promise<void> {
    return request<{ ok: true }>(`${BASE}/gist/gists/${encodeURIComponent(id)}`, { method: 'DELETE', signal })
      .then(() => undefined)
  },

  patchSavedGist(id: string, patch: GistMetaPatch, signal?: AbortSignal): Promise<SavedGist> {
    return readData<{ gist: SavedGist }>(`/gist/gists/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: patch,
      signal,
    }).then((response) => response.gist)
  },

  getSavedGist(id: string, signal?: AbortSignal): Promise<SavedGist> {
    return readData<{ gist: SavedGist }>(`/gist/gists/${encodeURIComponent(id)}`, { signal })
      .then((response) => response.gist)
  },

  searchSavedGists(query: string, signal?: AbortSignal): Promise<string[]> {
    return readData<{ ids: string[] }>(`/gist/gists/search?q=${encodeURIComponent(query)}`, { signal })
      .then((response) => response.ids)
  },

  batchDeleteGists(ids: string[], signal?: AbortSignal): Promise<{ count: number }> {
    return readData<{ count: number }>('/gist/gists/batch-delete', { method: 'POST', body: { ids }, signal })
  },

  batchUpdateGists(ids: string[], patch: GistBatchPatch, signal?: AbortSignal): Promise<{ count: number }> {
    return readData<{ count: number }>('/gist/gists/batch-update', { method: 'POST', body: { ids, patch }, signal })
  },

  getMirrors(signal?: AbortSignal): Promise<GithubMirrorSource[]> {
    return readData<{ mirrors: GithubMirrorSource[] }>('/mirrors', { signal }).then((response) => response.mirrors)
  },

  saveMirrors(mirrors: GithubMirrorSource[], signal?: AbortSignal): Promise<GithubMirrorSource[]> {
    return readData<{ mirrors: GithubMirrorSource[] }>('/mirrors', {
      method: 'PUT',
      body: { mirrors },
      signal,
    }).then((response) => response.mirrors)
  },

  probeMirrors(mirrors: readonly { id: string; url: string }[], signal?: AbortSignal): Promise<GithubMirrorProbeResult[]> {
    return readData<{ results: GithubMirrorProbeResult[] }>('/mirrors/probe', {
      method: 'POST',
      body: { mirrors },
      signal,
    }).then((response) => response.results)
  },

  getAccounts(signal?: AbortSignal): Promise<GithubAccountView[]> {
    return readData<{ accounts: GithubAccountView[] }>('/accounts', { signal }).then((response) => response.accounts)
  },

  addAccount(token: string, signal?: AbortSignal): Promise<GithubAccountView> {
    return readData<{ account: GithubAccountView }>('/accounts', {
      method: 'POST',
      body: { token },
      signal,
    }).then((response) => response.account)
  },

  deviceStart(signal?: AbortSignal): Promise<GithubDeviceFlowStart> {
    return readData<{ flow: GithubDeviceFlowStart }>('/accounts/device/start', {
      method: 'POST',
      signal,
    }).then((response) => response.flow)
  },

  devicePoll(deviceCode: string, signal?: AbortSignal): Promise<GithubDeviceFlowPoll> {
    return readData<GithubDeviceFlowPoll>('/accounts/device/poll', {
      method: 'POST',
      body: { deviceCode },
      signal,
    })
  },

  deleteAccount(id: string, signal?: AbortSignal): Promise<void> {
    return request<{ ok: true }>(`${BASE}/accounts/${encodeURIComponent(id)}`, { method: 'DELETE', signal })
      .then(() => undefined)
  },

  search(params: GithubSearchParams, signal?: AbortSignal): Promise<GithubSearchResult> {
    const query = new URLSearchParams({
      q: params.q,
      range: params.range,
      sort: params.sort,
      order: params.order,
      language: params.language,
      per_page: String(params.perPage),
      page: String(params.page),
    })
    return readData(`/search?${query.toString()}`, { signal })
  },

  discover(params: GithubDiscoverQuery, signal?: AbortSignal): Promise<GithubDiscoverResult> {
    const query = new URLSearchParams({
      chart: params.chart,
      platform: params.platform,
      topic: params.topic,
      category: params.category,
      q: params.query,
      language: params.language,
      updated: params.updated,
      tracked: params.tracked,
      installer: params.installerOnly ? '1' : '0',
      update_status: params.updateStatus,
      sort: params.sort,
      order: params.order,
      page: String(params.page),
      per_page: String(params.perPage),
    })
    return readData(`/discover?${query.toString()}`, { signal })
  },

  searchStore(
    params: { q: string; platform: GithubPlatformFilter; topic: string; category: GithubDiscoverCategory; sort: GithubSortKey; order: GithubOrder; page: number; perPage: number; language: string; updated: GithubUpdatedRange; tracked: GithubTrackedFilter; installerOnly: boolean; updateStatus: GithubUpdateFilter },
    signal?: AbortSignal,
  ): Promise<GithubDiscoverResult> {
    const query = new URLSearchParams({
      q: params.q,
      platform: params.platform,
      topic: params.topic,
      category: params.category,
      language: params.language,
      updated: params.updated,
      tracked: params.tracked,
      installer: params.installerOnly ? '1' : '0',
      update_status: params.updateStatus,
      sort: params.sort,
      order: params.order,
      page: String(params.page),
      per_page: String(params.perPage),
    })
    return readData(`/search/store?${query.toString()}`, { signal })
  },

  devProfile(login: string, signal?: AbortSignal): Promise<GithubDevProfile> {
    return readData<{ profile: GithubDevProfile }>(`/dev-profile?login=${encodeURIComponent(login)}`, { signal })
      .then((response) => response.profile)
  },

  listApps(signal?: AbortSignal): Promise<GithubTrackedApp[]> {
    return readData<{ apps: GithubTrackedApp[] }>('/apps', { signal }).then((response) => response.apps)
  },

  getPreferences(signal?: AbortSignal): Promise<GithubPreferences> {
    return readData<{ preferences: GithubPreferences }>('/apps/preferences', { signal }).then((response) => response.preferences)
  },

  savePreferences(preferences: GithubPreferences, signal?: AbortSignal): Promise<GithubPreferences> {
    return readData<{ preferences: GithubPreferences }>('/apps/preferences', {
      method: 'PUT',
      body: preferences,
      signal,
    }).then((response) => response.preferences)
  },

  upsertApp(app: GithubTrackedApp, signal?: AbortSignal): Promise<GithubTrackedApp> {
    return readData<{ app: GithubTrackedApp }>(`/apps/${encodeURIComponent(app.id)}`, {
      method: 'PUT',
      body: {
        repoId: app.repoId,
        fullName: app.fullName,
        repoUrl: app.repoUrl,
        ownerAvatarUrl: app.ownerAvatarUrl,
        platform: app.platform,
        assetPattern: app.assetPattern,
        installedTag: app.installedTag,
        installedAt: app.installedAt,
        updateCheckEnabled: app.updateCheckEnabled,
        skippedTag: app.skippedTag,
      },
      signal,
    }).then((response) => response.app)
  },

  deleteApp(id: string, signal?: AbortSignal): Promise<void> {
    return request<{ ok: true }>(`${BASE}/apps/${encodeURIComponent(id)}`, { method: 'DELETE', signal })
      .then(() => undefined)
  },

  checkApps(ids: string[], signal?: AbortSignal): Promise<GithubAppsCheckResult> {
    return readData('/apps/check', { method: 'POST', body: { ids }, signal })
  },

  repoDetail(fullName: string, defaultBranch?: string | null, parts?: readonly GithubRepoDetailPart[], signal?: AbortSignal): Promise<GithubRepoDetail> {
    const query = new URLSearchParams({ repo: fullName })
    if (defaultBranch) query.set('defaultBranch', defaultBranch)
    if (parts && parts.length > 0) query.set('parts', parts.join(','))
    return readData(`/repo-detail?${query.toString()}`, { signal })
  },

  repoLookup(fullName: string, signal?: AbortSignal): Promise<GithubRepo> {
    const query = new URLSearchParams({ repo: fullName })
    return readData<{ repo: GithubRepo }>(`/repo-lookup?${query.toString()}`, { signal })
      .then((response) => response.repo)
  },

  starred(page = 1, perPage = 100, signal?: AbortSignal): Promise<{ items: GithubRepo[]; hasNext: boolean }> {
    const query = new URLSearchParams({ page: String(page), per_page: String(perPage) })
    return readData(`/starred?${query.toString()}`, { signal })
  },

  gistDetail(id: string, accountId?: string | null, signal?: AbortSignal): Promise<GistItem> {
    const query = new URLSearchParams({ gist: id })
    if (accountId) query.set('account', accountId)
    return readData(`/gist/detail?${query.toString()}`, { signal })
  },

  remoteGistDetail(id: string, accountId?: string | null, signal?: AbortSignal): Promise<GistItem> {
    const query = new URLSearchParams({ account: accountId ?? '' })
    const suffix = accountId ? `?${query.toString()}` : ''
    return readData<{ gist: GistItem }>(`/gist/github-gists/${encodeURIComponent(id)}${suffix}`, { signal })
      .then((response) => response.gist)
  },

  remoteGists(
    type: RemoteGistType,
    username: string | null,
    page: number,
    accountId?: string | null,
    signal?: AbortSignal,
  ): Promise<GistListResult> {
    const query = new URLSearchParams({
      page: String(page),
      per_page: String(GIST_REMOTE_PER_PAGE),
    })
    if (type === 'mine' && accountId) query.set('account', accountId)
    if (type === 'user') {
      return readData(`/gist/users/${encodeURIComponent(username ?? '')}/gists?${query.toString()}`, { signal })
    }
    return readData(`/gist/${type}?${query.toString()}`, { signal })
  },

  createRemoteGist(input: CreateRemoteGistInput, accountId?: string | null, signal?: AbortSignal): Promise<GistItem> {
    return readData<{ gist: GistItem }>('/gist/github-gists', {
      method: 'POST',
      body: accountId ? { ...input, account: accountId } : input,
      signal,
    }).then((response) => response.gist)
  },

  updateRemoteGist(id: string, input: UpdateRemoteGistInput, accountId?: string | null, signal?: AbortSignal): Promise<GistItem> {
    return readData<{ gist: GistItem }>(`/gist/github-gists/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: accountId ? { ...input, account: accountId } : input,
      signal,
    }).then((response) => response.gist)
  },

  deleteRemoteGist(id: string, accountId?: string | null, signal?: AbortSignal): Promise<void> {
    const query = new URLSearchParams({ account: accountId ?? '' })
    const suffix = accountId ? `?${query.toString()}` : ''
    return request<{ ok: true }>(`${BASE}/gist/github-gists/${encodeURIComponent(id)}${suffix}`, {
      method: 'DELETE',
      signal,
    }).then(() => undefined)
  },

  createExport(gistId: string, format: GithubExportFormat, signal?: AbortSignal): Promise<GithubExportFile> {
    return readData<{ export: GithubExportFile }>(`/gists/${encodeURIComponent(gistId)}/exports`, {
      method: 'POST',
      body: { format },
      signal,
    }).then((response) => response.export)
  },

  listExports(signal?: AbortSignal): Promise<GithubExportFile[]> {
    return readData<{ exports: GithubExportFile[] }>('/exports', { signal }).then((response) => response.exports)
  },

  deleteExport(id: string, signal?: AbortSignal): Promise<void> {
    return request<{ ok: true }>(`${BASE}/exports/${encodeURIComponent(id)}`, { method: 'DELETE', signal })
      .then(() => undefined)
  },

  exportUrl(id: string): string {
    return `${BASE}/exports/${encodeURIComponent(id)}`
  },

  repoTree(repo: string, ref: string, path?: string, signal?: AbortSignal): Promise<GithubRepoTree> {
    const query = new URLSearchParams({ repo, ref })
    if (path) query.set('path', path)
    return readData<GithubRepoTree>(`/file-tree?${query.toString()}`, { signal })
  },

  repoFile(repo: string, ref: string, path: string, signal?: AbortSignal): Promise<GithubRepoFile> {
    const query = new URLSearchParams({ repo, ref, path })
    return readData<GithubRepoFile>(`/file?${query.toString()}`, { signal })
  },

  gistRevisions(id: string, accountId?: string | null, signal?: AbortSignal): Promise<GithubGistRevision[]> {
    const suffix = accountId ? `?account=${encodeURIComponent(accountId)}` : ''
    return readData<{ revisions: GithubGistRevision[] }>(`/gist/github-gists/${encodeURIComponent(id)}/revisions${suffix}`, { signal })
      .then((response) => response.revisions)
  },

  gistRevision(id: string, revision: string, accountId?: string | null, signal?: AbortSignal): Promise<GistItem> {
    const suffix = accountId ? `?account=${encodeURIComponent(accountId)}` : ''
    return readData<{ gist: GistItem }>(`/gist/github-gists/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revision)}${suffix}`, { signal })
      .then((response) => response.gist)
  },
}
