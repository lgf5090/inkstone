/** Runtime queues, revisions and pure patch helpers for the GitHub client store. */
import type { GistBatchPatch, GistMetaPatch, GithubCapabilities, GithubCollection, RepoBatchPatch, SavedGist } from '@shared/development/github/types'
import { useUi } from '../../../store/ui'
import { t } from '../../../lib/i18n'

export type CollectionKey = 'tags' | 'repos' | 'collections' | 'gistTags' | 'gists' | 'mirrors' | 'accounts' | 'apps'

export const COLLECTION_KEYS: readonly CollectionKey[] = ['tags', 'repos', 'collections', 'gistTags', 'gists', 'mirrors', 'accounts', 'apps']
export const DEFAULT_CAPABILITIES: GithubCapabilities = { exports: false, oauthDeviceFlow: false }
export const MAX_LOAD_PAGES = 50
const writeQueues = new Map<string, Promise<void>>()
const revisions = new Map<CollectionKey, number>()
let revisionSequence = 0
let writeEpoch = 0
let loadPromise: Promise<void> | null = null
let bootstrapSequence = 0

export class GithubSessionChangedError extends Error {}

export function bump(collection: CollectionKey): number {
  revisionSequence += 1
  revisions.set(collection, revisionSequence)
  return revisionSequence
}

export function isCurrent(collection: CollectionKey, revision: number): boolean {
  return revisions.get(collection) === revision
}

export function enqueue<T>(key: string, task: () => Promise<T>, onStale?: () => T): Promise<T> {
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

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function notifyFailure(error: unknown): void {
  if (error instanceof GithubSessionChangedError) return
  const description = errorText(error)
  useUi.getState().toast({
    title: t('development.github.errors.unknown'),
    ...(description ? { description } : {}),
    tone: 'danger',
  })
}

export function upsertById<T extends { id: string }>(items: readonly T[], item: T): T[] {
  const present = items.some((entry) => entry.id === item.id)
  if (!present) return [item, ...items]
  return items.map((entry) => (entry.id === item.id ? item : entry))
}

export function upsertCollectionById(items: readonly GithubCollection[], item: GithubCollection): GithubCollection[] {
  const present = items.some((entry) => entry.id === item.id)
  if (!present) return [...items, item]
  return items.map((entry) => (entry.id === item.id ? item : entry))
}

export function stripRepoIdsFromCollections(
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

export function stripTags<T extends { tagIds: string[]; updatedAt: number }>(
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

export function applyBatchPatch<T extends { pinned: boolean; favorited: boolean; tagIds: string[]; updatedAt: number }>(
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

export function applyGistMeta(gist: SavedGist, patch: GistMetaPatch): SavedGist {
  const next = { ...gist }
  if (patch.description !== undefined) next.description = patch.description
  if (patch.tagIds !== undefined) next.tagIds = patch.tagIds
  if (patch.pinned !== undefined) next.pinned = patch.pinned
  if (patch.favorited !== undefined) next.favorited = patch.favorited
  if (patch.notes !== undefined) next.notes = patch.notes
  next.updatedAt = Date.now()
  return next
}
export const getLoadPromise = (): Promise<void> | null => loadPromise
export const setLoadPromise = (value: Promise<void> | null): void => { loadPromise = value }
export const nextBootstrapSequence = (): number => ++bootstrapSequence
export const isBootstrapCurrent = (sequence: number): boolean => sequence === bootstrapSequence
export function resetGithubRuntime(): void {
  bootstrapSequence += 1
  loadPromise = null
  writeEpoch += 1
  writeQueues.clear()
  for (const collection of COLLECTION_KEYS) bump(collection)
}

