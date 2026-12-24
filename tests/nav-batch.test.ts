import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NAV_SETTINGS, type NavBootstrap, type NavLink } from '../src/shared/nav/model'
import type { PublicUser } from '../src/shared/types'
import { navApi } from '../src/client/features/nav/api'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'

const BOOTSTRAP: NavBootstrap = {
  categories: [],
  links: [],
  visits: {},
  settings: DEFAULT_NAV_SETTINGS,
  webdav: { url: '', username: '', hasPassword: false },
  counts: { total: 0, byCategory: {} },
  serverTime: 1,
}

const USER: PublicUser = { id: 'user-1', login: 'user-1', username: 'user-1', name: 'user-1', avatarUrl: '', role: 'member', createdAt: 0 }

function link(id: string, overrides: Partial<NavLink> = {}): NavLink {
  return {
    id, title: id, url: `https://old.example/${id}`, icon: null, description: null, categoryId: 'cat-a',
    tags: [], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1, updatedAt: 1, ...overrides,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  useSession.setState({ user: USER })
  useNavStore.setState({
    links: [], unlocks: {}, tags: [], counts: { total: 0, byCategory: {} },
    pinnedTotal: null, normalTotal: null, nextOffset: null,
  })
  vi.spyOn(navApi, 'bootstrap').mockResolvedValue(BOOTSTRAP)
})

describe('navigation batch results', () => {
  it('aggregates per-item rewrite results across chunks without a full refresh', async () => {
    const ids = Array.from({ length: 501 }, (_, index) => String(index).padStart(26, '0'))
    const request = vi.spyOn(navApi, 'batch')
      .mockResolvedValueOnce({ updated: ids.slice(0, 500).map((id) => ({ id, url: `https://new.example/${id}` })), failed: [] })
      .mockResolvedValueOnce({ updated: [], failed: [{ id: ids[500]!, error: 'invalid_url' }] })
    useNavStore.setState({ links: [link(ids[0]!), link(ids[500]!)] })
    const bootstrap = vi.mocked(navApi.bootstrap)

    const result = await useNavStore.getState().batch({ action: 'rewrite', ids, template: 'https://new.example/{old}' })
    expect(request).toHaveBeenCalledTimes(2)
    expect(result).toEqual({
      updated: ids.slice(0, 500).map((id) => ({ id, url: `https://new.example/${id}` })),
      failed: [{ id: ids[500], error: 'invalid_url' }],
    })
    expect(bootstrap).not.toHaveBeenCalled()
    expect(useNavStore.getState().links.find((item) => item.id === ids[0])?.url).toBe(`https://new.example/${ids[0]}`)
    expect(useNavStore.getState().links.find((item) => item.id === ids[500])?.url).toBe(`https://old.example/${ids[500]}`)
  })

  it('applies delete results locally while keeping loaded pagination depth', async () => {
    vi.spyOn(navApi, 'batch').mockResolvedValueOnce({ deleted: 1, failed: ['link-b'] })
    useNavStore.setState({
      links: [link('link-a', { pinned: true, tags: ['pinned'] }), link('link-b', { tags: ['kept'] })],
      counts: { total: 600, byCategory: { 'cat-a': 600 } },
      tags: ['kept', 'pinned'], pinnedTotal: 10, normalTotal: 590, nextOffset: 500,
    })

    await useNavStore.getState().batch({ action: 'delete', ids: ['link-a', 'link-b'] })

    const state = useNavStore.getState()
    expect(vi.mocked(navApi.bootstrap)).not.toHaveBeenCalled()
    expect(state.links.map((item) => item.id)).toEqual(['link-b'])
    expect(state.counts).toEqual({ total: 599, byCategory: { 'cat-a': 599 } })
    expect(state.pinnedTotal).toBe(9)
    expect(state.normalTotal).toBe(590)
    expect(state.nextOffset).toBe(499)
    expect(state.tags).toEqual(['kept'])
  })

  it('refreshes when deleted ids are not in the loaded page', async () => {
    vi.spyOn(navApi, 'batch').mockResolvedValueOnce({ deleted: 1, failed: [] })
    useNavStore.setState({ links: [], counts: { total: 600, byCategory: { 'cat-a': 600 } }, nextOffset: 500 })

    await useNavStore.getState().batch({ action: 'delete', ids: ['link-unloaded'] })

    expect(vi.mocked(navApi.bootstrap)).toHaveBeenCalledTimes(1)
  })

  it('moves loaded links between categories locally', async () => {
    vi.spyOn(navApi, 'batch').mockResolvedValueOnce({ moved: 1, failed: ['link-b'] })
    useNavStore.setState({
      links: [link('link-a'), link('link-b')],
      counts: { total: 2, byCategory: { 'cat-a': 2, 'cat-b': 0 } },
    })

    await useNavStore.getState().batch({ action: 'move', ids: ['link-a', 'link-b'], fallbackCategoryId: 'cat-b' })

    const state = useNavStore.getState()
    expect(vi.mocked(navApi.bootstrap)).not.toHaveBeenCalled()
    expect(state.links.find((item) => item.id === 'link-a')?.categoryId).toBe('cat-b')
    expect(state.links.find((item) => item.id === 'link-b')?.categoryId).toBe('cat-a')
    expect(state.counts).toEqual({ total: 2, byCategory: { 'cat-a': 1, 'cat-b': 1 } })
  })

  it('replaces tags locally for a full library and refreshes a paged library', async () => {
    vi.spyOn(navApi, 'batch')
      .mockResolvedValueOnce({ tagged: ['link-a'], failed: [] })
      .mockResolvedValueOnce({ tagged: ['link-a'], failed: [] })
    useNavStore.setState({
      links: [link('link-a', { tags: ['old'] }), link('link-b', { tags: ['other'] })],
      counts: { total: 2, byCategory: { 'cat-a': 2 } },
    })

    await useNavStore.getState().batch({ action: 'tags', ids: ['link-a'], tags: ['new', 'shared'] })
    let state = useNavStore.getState()
    expect(vi.mocked(navApi.bootstrap)).not.toHaveBeenCalled()
    expect(state.links.find((item) => item.id === 'link-a')?.tags).toEqual(['new', 'shared'])
    expect(state.tags).toEqual(['new', 'other', 'shared'])

    useNavStore.setState({ nextOffset: 500 })
    await useNavStore.getState().batch({ action: 'tags', ids: ['link-a'], tags: ['new'] })
    state = useNavStore.getState()
    expect(vi.mocked(navApi.bootstrap)).toHaveBeenCalledTimes(1)
    expect(state.links).toEqual([])
  })

  it('refreshes committed chunks when a later request fails', async () => {
    const ids = Array.from({ length: 501 }, (_, index) => String(index).padStart(26, '0'))
    vi.spyOn(navApi, 'batch')
      .mockResolvedValueOnce({ updated: ids.slice(0, 500).map((id) => ({ id, url: `https://new.example/${id}` })), failed: [] })
      .mockRejectedValueOnce(new Error('second chunk failed'))
    const bootstrap = vi.mocked(navApi.bootstrap)

    await expect(useNavStore.getState().batch({ action: 'rewrite', ids, template: 'https://new.example/{old}' })).rejects.toThrow('second chunk failed')
    expect(bootstrap).toHaveBeenCalledTimes(1)
  })
})