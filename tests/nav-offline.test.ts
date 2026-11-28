// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NAV_SETTINGS, type NavBootstrap, type NavCategory, type NavLink } from '../src/shared/nav/model'
import { navApi } from '../src/client/features/nav/api'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'
import { readOfflineQueue } from '../src/client/features/nav/offline'

const category: NavCategory = { id: 'a'.repeat(26), name: 'Tools', icon: 'folder', parentId: null, hasPassword: false, passwordMode: 'none', sortOrder: 0, createdAt: 1 }
const settings = { ...DEFAULT_NAV_SETTINGS, display: { ...DEFAULT_NAV_SETTINGS.display, offlineLibrary: true } }
const bootstrap: NavBootstrap = { categories: [category], links: [], visits: {}, settings, webdav: { url: '', username: '', hasPassword: false }, counts: { total: 0, byCategory: {} }, serverTime: 1 }

beforeEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
  useSession.setState({ user: { id: 'user-1' } as never })
  useNavStore.setState({ categories: [category], links: [], counts: { total: 0, byCategory: {} }, settings, unlocks: {} })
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
})
