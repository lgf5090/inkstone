import {
  DEFAULT_GIST_PREFS,
  GIST_FAV_VIEW,
  GIST_PINNED_VIEW,
  GITHUB_COLLECTION_VIEW_PREFIX,
  GITHUB_FAV_VIEW,
  GITHUB_PINNED_VIEW,
  type GistPrefs,
  type GistViewId,
  type GithubCollection,
  type GithubTag,
  type GithubViewId,
  type SavedGist,
  type SavedGithubRepo,
} from '@shared/development/github/types'
import { collectTagDescendants } from './tags'

function tagIdOf(view: string): string | null {
  return view.startsWith('tag:') ? view.slice(4) || null : null
}

function collectionIdOf(view: string): string | null {
  return view.startsWith(GITHUB_COLLECTION_VIEW_PREFIX)
    ? view.slice(GITHUB_COLLECTION_VIEW_PREFIX.length) || null
    : null
}

function collectionSubtreeIds(collections: readonly GithubCollection[], rootId: string): string[] {
  const children = new Map<string | null, string[]>()
  const existingIds = new Set(collections.map((collection) => collection.id))
  for (const collection of collections) {
    const parentId = collection.parentId && existingIds.has(collection.parentId) ? collection.parentId : null
    const list = children.get(parentId)
    if (list) list.push(collection.id)
    else children.set(parentId, [collection.id])
  }
  const collected = new Set<string>([rootId])
  const queue = [rootId]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const childId of children.get(current) ?? []) {
      if (collected.has(childId)) continue
      collected.add(childId)
      queue.push(childId)
    }
  }
  return [...collected]
}

function matchesRepo(repo: SavedGithubRepo, query: string, tagsById: ReadonlyMap<string, GithubTag>): boolean {
  if (!query) return true
  return (
    repo.fullName.toLowerCase().includes(query) ||
    (repo.data.description ?? '').toLowerCase().includes(query) ||
    repo.notes.toLowerCase().includes(query) ||
    repo.data.topics.some((topic) => topic.toLowerCase().includes(query)) ||
    repo.tagIds.some((tagId) => (tagsById.get(tagId)?.name ?? '').toLowerCase().includes(query))
  )
}

function matchesGist(gist: SavedGist, query: string): boolean {
  if (!query) return true
  if (gist.description.toLowerCase().includes(query)) return true
  return gist.data.files.some(
    (file) => file.filename.toLowerCase().includes(query) || (file.content || file.preview || '').toLowerCase().includes(query),
  )
}

export function sortSavedRepos(repos: readonly SavedGithubRepo[]): SavedGithubRepo[] {
  return repos.toSorted((left, right) => {
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
    if (left.favorited !== right.favorited) return left.favorited ? -1 : 1
    return right.updatedAt - left.updatedAt
  })
}

export function filterRepos(
  repos: readonly SavedGithubRepo[],
  view: GithubViewId,
  query: string,
  collections: readonly GithubCollection[] = [],
  tags: readonly GithubTag[] = [],
): SavedGithubRepo[] {
  const normalized = query.trim().toLowerCase()
  const tagsById = new Map(tags.map((tag) => [tag.id, tag]))
  const selectedCollectionId = collectionIdOf(view)
  if (selectedCollectionId) {
    const collectionIds = collectionSubtreeIds(collections, selectedCollectionId)
    const collectionsById = new Map(collections.map((collection) => [collection.id, collection]))
    const repoIds = new Set<string>()
    for (const collectionId of collectionIds) {
      for (const repoId of collectionsById.get(collectionId)?.repoIds ?? []) repoIds.add(repoId)
    }
    const byId = new Map(repos.map((repo) => [repo.id, repo]))
    return [...repoIds]
      .map((id) => byId.get(id))
      .filter((repo): repo is SavedGithubRepo => Boolean(repo))
      .filter((repo) => matchesRepo(repo, normalized, tagsById))
  }
  const selectedTagId = tagIdOf(view)
  const selectedTagIds = selectedTagId ? new Set(collectTagDescendants(tags, selectedTagId)) : null
  return repos.filter((repo) => {
    if (view === GITHUB_PINNED_VIEW && !repo.pinned) return false
    if (view === GITHUB_FAV_VIEW && !repo.favorited) return false
    if (selectedTagIds && !repo.tagIds.some((tagId) => selectedTagIds.has(tagId))) return false
    return matchesRepo(repo, normalized, tagsById)
  })
}

export function filterGists(
  gists: readonly SavedGist[],
  view: GistViewId,
  query: string,
  tags: readonly GithubTag[] = [],
): SavedGist[] {
  const normalized = query.trim().toLowerCase()
  const selectedTagId = tagIdOf(view)
  const selectedTagIds = selectedTagId ? new Set(collectTagDescendants(tags, selectedTagId)) : null
  return gists.filter((gist) => {
    if (view === GIST_PINNED_VIEW && !gist.pinned) return false
    if (view === GIST_FAV_VIEW && !gist.favorited) return false
    if (selectedTagIds && !gist.tagIds.some((tagId) => selectedTagIds.has(tagId))) return false
    return matchesGist(gist, normalized)
  })
}

export function sortGists(
  gists: readonly SavedGist[],
  prefs: GistPrefs = DEFAULT_GIST_PREFS,
): SavedGist[] {
  const direction = prefs.order === 'asc' ? 1 : -1
  return gists.toSorted((left, right) => {
    if (prefs.sort !== 'description' && left.pinned !== right.pinned) return left.pinned ? -1 : 1
    switch (prefs.sort) {
      case 'created':
        return (left.createdAt - right.createdAt) * direction
      case 'files':
        return (left.data.fileCount - right.data.fileCount) * direction
      case 'description':
        return left.description.localeCompare(right.description) * direction
      default:
        return (left.updatedAt - right.updatedAt) * direction
    }
  })
}
