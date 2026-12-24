// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NAV_SETTINGS, type NavBootstrap, type NavCategory, type NavLink } from '../src/shared/nav/model'
import type { PublicUser } from '../src/shared/types'
import { navApi } from '../src/client/features/nav/api'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'
import { readOfflineQueue } from '../src/client/features/nav/offline'
import { ApiError } from '../src/client/lib/api'

const category: NavCategory = { id: 'a'.repeat(26), name: 'Tools', icon: 'folder', parentId: null, hasPassword: false, passwordMode: 'none', sortOrder: 0, createdAt: 1 }
const settings = { ...DEFAULT_NAV_SETTINGS, display: { ...DEFAULT_NAV_SETTINGS.display, offlineLibrary: true } }
const bootstrap: NavBootstrap = { categories: [category], links: [], visits: {}, settings, webdav: { url: '', username: '', hasPassword: false }, counts: { total: 0, byCategory: {} }, serverTime: 1 }

const USER: PublicUser = { id: 'user-1', login: 'user-1', username: 'user-1', name: 'user-1', avatarUrl: '', role: 'member', createdAt: 0 }

beforeEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
  useSession.setState({ user: USER })
  useNavStore.setState({ categories: [category], links: [], counts: { total: 0, byCategory: {} }, settings, unlocks: {}, loadMoreError: null })
})

describe('navigation offline library', () => {
  it('queues an offline create, serves the saved library and replays it once online', async () => {
    vi.spyOn(navApi, 'bootstrap').mockResolvedValueOnce(bootstrap)
    await useNavStore.getState().load(true)
    const create = vi.spyOn(navApi, 'createLink').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const created = await useNavStore.getState().createLink({ title: 'Offline link', url: 'https://offline.example/', categoryId: category.id, tags: ['offline'] })
    expect(created.title).toBe('Offline link')
    expect(useNavStore.getState().links.map((link) => link.id)).toContain(created.id)
    expect(readOfflineQueue('user-1')).toHaveLength(1)

    vi.mocked(navApi.bootstrap).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await useNavStore.getState().load(true)
    expect(useNavStore.getState().status).toBe('ready')
    expect(useNavStore.getState().error).toBe('offline')
    expect(useNavStore.getState().links.map((link) => link.id)).toContain(created.id)

    const saved: NavLink = { ...created, tags: ['offline'] }
    create.mockResolvedValueOnce({ link: saved })
    vi.mocked(navApi.bootstrap).mockResolvedValueOnce({ ...bootstrap, links: [saved], counts: { total: 1, byCategory: { [category.id]: 1 } } })
    await useNavStore.getState().load(true)
    expect(readOfflineQueue('user-1')).toEqual([])
    expect(useNavStore.getState().error).toBeNull()
    expect(useNavStore.getState().links[0]?.id).toBe(created.id)
  })

  it('drops a permanently rejected offline create and reports it', async () => {
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(bootstrap)
    await useNavStore.getState().load(true)
    const create = vi.spyOn(navApi, 'createLink').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const created = await useNavStore.getState().createLink({ title: 'Conflicted link', url: 'https://conflict.example/', categoryId: category.id })
    expect(readOfflineQueue('user-1')).toHaveLength(1)

    create.mockRejectedValueOnce(new ApiError(409, 'conflict', 'Already exists'))
    await useNavStore.getState().load(true)
    expect(readOfflineQueue('user-1')).toEqual([])
    expect(useNavStore.getState().error).toBeNull()
    expect(useNavStore.getState().offlineDiscarded).toBe(1)
    expect(created.id).toBeTruthy()
  })

  it('skips later mutations for a link once an earlier queued change is discarded', async () => {
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(bootstrap)
    await useNavStore.getState().load(true)
    const create = vi.spyOn(navApi, 'createLink').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const created = await useNavStore.getState().createLink({ title: 'Conflicted chain', url: 'https://chain.example/', categoryId: category.id })
    const update = vi.spyOn(navApi, 'updateLink').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await useNavStore.getState().updateLink(created.id, { title: 'Renamed offline' })
    const remove = vi.spyOn(navApi, 'deleteLink').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await useNavStore.getState().deleteLink(created.id)
    expect(readOfflineQueue('user-1')).toHaveLength(3)
    const updateCalls = update.mock.calls.length
    const removeCalls = remove.mock.calls.length

    create.mockRejectedValueOnce(new ApiError(409, 'conflict', 'Already exists'))
    await useNavStore.getState().load(true)
    expect(create).toHaveBeenCalledTimes(2)
    expect(update).toHaveBeenCalledTimes(updateCalls)
    expect(remove).toHaveBeenCalledTimes(removeCalls)
    expect(readOfflineQueue('user-1')).toEqual([])
    expect(useNavStore.getState().offlineDiscarded).toBe(1)
  })

  it('replays later entries after a permanently failed head and backs off retryable failures', async () => {
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue({ ...bootstrap, links: [createdLink()], counts: { total: 1, byCategory: { [category.id]: 1 } } })
    await useNavStore.getState().load(true)
    const create = vi.spyOn(navApi, 'createLink')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new ApiError(400, 'bad_request', 'Stale category'))
      .mockResolvedValueOnce({ link: createdLink() })
    await useNavStore.getState().createLink({ title: 'Bad head', url: 'https://bad.example/', categoryId: category.id })
    await useNavStore.getState().createLink({ title: 'Good tail', url: 'https://good.example/', categoryId: category.id })
    expect(readOfflineQueue('user-1')).toHaveLength(2)

    await useNavStore.getState().load(true)
    expect(create).toHaveBeenCalledTimes(4)
    expect(readOfflineQueue('user-1')).toEqual([])
    expect(useNavStore.getState().offlineDiscarded).toBe(1)

    // Retryable 500 keeps the entry with a growing attempt count and a future retry time.
    vi.mocked(navApi.bootstrap).mockResolvedValue(bootstrap)
    await useNavStore.getState().load(true)
    create.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new ApiError(500, 'internal', 'Boom'))
    await useNavStore.getState().createLink({ title: 'Retry me', url: 'https://retry.example/', categoryId: category.id })
    await useNavStore.getState().load(false)
    const queued = readOfflineQueue('user-1')
    expect(queued).toHaveLength(1)
    expect(queued[0]?.attempts).toBe(1)
    expect(queued[0]?.lastError).toContain('Boom')
    expect(queued[0]?.nextAttemptAt).toBeGreaterThan(Date.now())
    expect(useNavStore.getState().error).toBe('offline_queue')
  })

  it('shares one replay request across concurrent online loads', async () => {
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(bootstrap)
    await useNavStore.getState().load(true)
    const create = vi.spyOn(navApi, 'createLink').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const created = await useNavStore.getState().createLink({ title: 'Concurrent replay', url: 'https://concurrent.example/', categoryId: category.id })
    let resolveCreate!: (value: { link: NavLink }) => void
    create.mockImplementationOnce(() => new Promise((resolve) => { resolveCreate = resolve }))

    const first = useNavStore.getState().load(true)
    const second = useNavStore.getState().load(true)
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2))
    resolveCreate({ link: created })
    await Promise.all([first, second])
    expect(create).toHaveBeenCalledTimes(2)
    expect(readOfflineQueue('user-1')).toEqual([])
  })

  it('keeps offline visits pending and writes them once the connection recovers', async () => {
    const link = createdLink()
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue({ ...bootstrap, links: [link], counts: { total: 1, byCategory: { [category.id]: 1 } } })
    await useNavStore.getState().load(true)
    const visits = vi.spyOn(navApi, 'visits')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ ok: true })
    useNavStore.getState().recordVisit(link)
    useNavStore.getState().flushVisits(false)
    await vi.waitFor(() => expect(visits).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))

    useNavStore.getState().flushVisits(false)
    await vi.waitFor(() => expect(visits).toHaveBeenCalledTimes(2))
    expect(visits.mock.calls[1]?.[1]).toEqual([{ linkId: link.id, count: 1 }])
  })

  it('keeps pinned totals and tag filters in sync across offline creates, updates and deletes', async () => {
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(bootstrap)
    await useNavStore.getState().load(true)
    useNavStore.setState({ pinnedTotal: 0, normalTotal: 0 })

    vi.spyOn(navApi, 'createLink').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const created = await useNavStore.getState().createLink({
      title: 'Pinned offline', url: 'https://pinned.example/', categoryId: category.id, pinned: true, tags: ['alpha', 'beta'],
    })
    expect(useNavStore.getState().pinnedTotal).toBe(1)
    expect(useNavStore.getState().normalTotal).toBe(0)
    expect(useNavStore.getState().tags).toEqual(['alpha', 'beta'])

    vi.spyOn(navApi, 'updateLink').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await useNavStore.getState().updateLink(created.id, { pinned: false, tags: ['gamma'] })
    expect(useNavStore.getState().pinnedTotal).toBe(0)
    expect(useNavStore.getState().normalTotal).toBe(1)
    expect(useNavStore.getState().tags).toEqual(['gamma'])

    vi.spyOn(navApi, 'deleteLink').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await useNavStore.getState().deleteLink(created.id)
    expect(useNavStore.getState().normalTotal).toBe(0)
    expect(useNavStore.getState().tags).toEqual([])
  })

  it('retries a failed visit batch with the same id and falls back when randomUUID is missing', async () => {
    const link = createdLink()
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue({ ...bootstrap, links: [link], counts: { total: 1, byCategory: { [category.id]: 1 } } })
    await useNavStore.getState().load(true)
    const visits = vi.spyOn(navApi, 'visits').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ ok: true })
    useNavStore.getState().recordVisit(link)
    useNavStore.getState().flushVisits(false)
    await vi.waitFor(() => expect(visits).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    useNavStore.getState().flushVisits(false)
    await vi.waitFor(() => expect(visits).toHaveBeenCalledTimes(2))
    expect(visits.mock.calls[1]?.[0]).toBe(visits.mock.calls[0]?.[0])
    expect(visits.mock.calls[1]?.[1]).toEqual([{ linkId: link.id, count: 1 }])
    await new Promise((resolve) => setTimeout(resolve, 0))

    const descriptor = Object.getOwnPropertyDescriptor(crypto, 'randomUUID')
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true })
    try {
      visits.mockResolvedValueOnce({ ok: true })
      useNavStore.getState().recordVisit(link)
      useNavStore.getState().flushVisits(false)
      await vi.waitFor(() => expect(visits).toHaveBeenCalledTimes(3))
      expect(visits.mock.calls[2]?.[0]).toEqual(expect.stringMatching(/^visit-/))
      await new Promise((resolve) => setTimeout(resolve, 0))
    } finally {
      if (descriptor) Object.defineProperty(crypto, 'randomUUID', descriptor)
    }
  })

  it('treats a missing offline delete as already applied and replays on the online event', async () => {
    const link: NavLink = { ...createdLink(), categoryId: category.id }
    const data = { ...bootstrap, links: [link], counts: { total: 1, byCategory: { [category.id]: 1 } } }
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(data)
    await useNavStore.getState().load(true)
    vi.spyOn(navApi, 'deleteLink').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await useNavStore.getState().deleteLink(link.id)
    expect(readOfflineQueue('user-1')).toHaveLength(1)

    vi.mocked(navApi.deleteLink).mockRejectedValueOnce(new ApiError(404, 'not_found', 'Gone'))
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(readOfflineQueue('user-1')).toEqual([]))
  })
})

function createdLink(): NavLink {
  return {
    id: 'b'.repeat(26), title: 'Delete me', url: 'https://delete.example/', icon: null, description: null,
    categoryId: 'a'.repeat(26), tags: [], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1, updatedAt: 1,
  }
}
