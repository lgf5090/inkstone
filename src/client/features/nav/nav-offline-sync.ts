import { newNavId, normalizeLinkUrl, normalizeNavTags, type NavCategory, type NavLink } from '@shared/nav/model'
import { ApiError } from '../../lib/api'
import { navApi } from './api'
import { isRetryableOfflineError, readOfflineQueue, writeOfflineQueue, type OfflineMutationInput } from './offline'

export interface OfflineReplayResult {
  done: boolean
  discarded: number
  discardError: string | null
}

let offlineReplay: { userId: string; promise: Promise<OfflineReplayResult> } | null = null

export function replayOfflineQueue(user: string, unlocks: string[], ignoreBackoff: boolean): Promise<OfflineReplayResult> {
  if (offlineReplay?.userId === user) return offlineReplay.promise
  const promise = (async (): Promise<OfflineReplayResult> => {
    const queue = readOfflineQueue(user)
    const remaining: typeof queue = []
    const skippedIds = new Set<string>()
    let discarded = 0
    let discardError: string | null = null
    const now = Date.now()
    for (const mutation of queue) {
      const linkId = mutation.kind === 'create'
        ? (typeof mutation.body.id === 'string' ? mutation.body.id : null)
        : mutation.id
      if (linkId && skippedIds.has(linkId)) continue
      if (!ignoreBackoff && mutation.nextAttemptAt && mutation.nextAttemptAt > now) {
        remaining.push(mutation)
        continue
      }
      try {
        if (mutation.kind === 'create') await navApi.createLink(mutation.body, unlocks)
        else if (mutation.kind === 'update') await navApi.updateLink(mutation.id, mutation.body, unlocks)
        else await navApi.deleteLink(mutation.id, unlocks)
      } catch (error) {
        if (mutation.kind === 'delete' && error instanceof ApiError && error.status === 404) continue
        if (isRetryableOfflineError(error)) {
          const attempts = mutation.attempts + 1
          remaining.push({
            ...mutation,
            attempts,
            lastError: error instanceof Error ? error.message : String(error),
            nextAttemptAt: Date.now() + Math.min(60_000 * 2 ** (attempts - 1), 30 * 60_000),
          })
          continue
        }
        discarded += 1
        discardError = error instanceof Error ? error.message : String(error)
        if (linkId) skippedIds.add(linkId)
      }
    }
    writeOfflineQueue(user, remaining)
    return { done: remaining.length === 0, discarded, discardError }
  })()
  offlineReplay = { userId: user, promise }
  void promise.then(
    () => { if (offlineReplay?.promise === promise) offlineReplay = null },
    () => { if (offlineReplay?.promise === promise) offlineReplay = null },
  )
  return promise
}

export function resetOfflineReplay(): void {
  offlineReplay = null
}

/** Next position after the largest value in a collection, without spreading a large array into Math.max. */
function nextOrder(links: readonly NavLink[], pick: (link: NavLink) => number): number {
  let max = -1
  for (const link of links) {
    const value = pick(link)
    if (value > max) max = value
  }
  return max + 1
}

interface OfflineLinkState {
  categories: readonly NavCategory[]
  links: readonly NavLink[]
}

export function buildOfflineLink(
  body: unknown,
  state: OfflineLinkState,
): { link: NavLink; mutation: OfflineMutationInput } | null {
  const data = body as Record<string, unknown>
  const title = typeof data.title === 'string' ? data.title.trim() : ''
  const url = typeof data.url === 'string' ? normalizeLinkUrl(data.url) : null
  const categoryId = typeof data.categoryId === 'string' ? data.categoryId : ''
  if (!title || !url || !state.categories.some((category) => category.id === categoryId)) return null
  const now = Date.now()
  const pinned = data.pinned === true
  const link: NavLink = {
    id: newNavId(), title, url, categoryId,
    icon: typeof data.icon === 'string' ? data.icon : null,
    description: typeof data.description === 'string' ? data.description : null,
    tags: normalizeNavTags(Array.isArray(data.tags) ? data.tags.filter((tag): tag is string => typeof tag === 'string') : []),
    pinned,
    pinnedOrder: pinned ? nextOrder(state.links.filter((item) => item.pinned), (item) => item.pinnedOrder) : 0,
    sortOrder: nextOrder(state.links.filter((item) => item.categoryId === categoryId), (item) => item.sortOrder),
    createdAt: now,
    updatedAt: now,
  }
  return { link, mutation: { kind: 'create', body: { ...data, id: link.id, title, url, tags: link.tags } } }
}

export function buildOfflineUpdate(
  id: string,
  body: unknown,
  state: OfflineLinkState,
): { link: NavLink; mutation: OfflineMutationInput } | null {
  const existing = state.links.find((item) => item.id === id)
  if (!existing) return null
  const data = body as Record<string, unknown>
  const patch: Partial<NavLink> = {}
  if (typeof data.title === 'string') patch.title = data.title.trim()
  if (typeof data.url === 'string') {
    const url = normalizeLinkUrl(data.url)
    if (!url) return null
    patch.url = url
  }
  if (typeof data.icon === 'string' || data.icon === null) patch.icon = data.icon
  if (typeof data.description === 'string' || data.description === null) patch.description = data.description
  if (Array.isArray(data.tags)) patch.tags = normalizeNavTags(data.tags.filter((tag): tag is string => typeof tag === 'string'))
  if (typeof data.categoryId === 'string') {
    if (!state.categories.some((category) => category.id === data.categoryId)) return null
    patch.categoryId = data.categoryId
  }
  if (typeof data.pinned === 'boolean') patch.pinned = data.pinned
  const link: NavLink = { ...existing, ...patch, updatedAt: Date.now() }
  if (patch.categoryId && patch.categoryId !== existing.categoryId) link.sortOrder = nextOrder(state.links.filter((item) => item.categoryId === link.categoryId), (item) => item.sortOrder)
  if (patch.pinned === true && !existing.pinned) link.pinnedOrder = nextOrder(state.links.filter((item) => item.pinned), (item) => item.pinnedOrder)
  if (patch.pinned === false) link.pinnedOrder = 0
  return { link, mutation: { kind: 'update', id, body: patch } }
}