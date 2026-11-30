import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NAV_SETTINGS, type NavBootstrap } from '../src/shared/nav/model'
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

beforeEach(() => {
  vi.restoreAllMocks()
  useSession.setState({ user: USER })
  useNavStore.setState({ links: [], unlocks: {} })
  vi.spyOn(navApi, 'bootstrap').mockResolvedValue(BOOTSTRAP)
})

describe('navigation batch results', () => {
  it('aggregates per-item rewrite results across chunks and refreshes once', async () => {
    const ids = Array.from({ length: 501 }, (_, index) => String(index).padStart(26, '0'))
    const request = vi.spyOn(navApi, 'batch')
      .mockResolvedValueOnce({ updated: ids.slice(0, 500).map((id) => ({ id, url: `https://new.example/${id}` })), failed: [] })
      .mockResolvedValueOnce({ updated: [], failed: [{ id: ids[500]!, error: 'invalid_url' }] })
    const bootstrap = vi.mocked(navApi.bootstrap)

    const result = await useNavStore.getState().batch({ action: 'rewrite', ids, template: 'https://new.example/{old}' })
    expect(request).toHaveBeenCalledTimes(2)
    expect(result).toEqual({
      updated: ids.slice(0, 500).map((id) => ({ id, url: `https://new.example/${id}` })),
      failed: [{ id: ids[500], error: 'invalid_url' }],
    })
    expect(bootstrap).toHaveBeenCalledTimes(1)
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
