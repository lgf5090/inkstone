// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicUser } from '../src/shared/types'
import { DEFAULT_NAV_SETTINGS, NAV_LIMITS, type NavBootstrap } from '../src/shared/nav/model'
import { navApi } from '../src/client/features/nav/api'
import { useSession } from '../src/client/store/session'
import { clearNavSessionState, requestTokens, useNavStore } from '../src/client/features/nav/nav-store'

const BOOTSTRAP: NavBootstrap = {
  categories: [], links: [], visits: {}, settings: DEFAULT_NAV_SETTINGS,
  webdav: { url: '', username: '', hasPassword: false }, counts: { total: 0, byCategory: {} }, serverTime: 1,
}

const USER: PublicUser = {
  id: 'user-1', login: 'user-1', name: 'user-1', avatarUrl: '', role: 'member', createdAt: 0, username: 'user-1',
}

describe('navigation unlock store', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.sessionStorage.clear()
    useSession.setState({ user: USER })
    useNavStore.setState({ unlocks: {}, status: 'ready' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function unlockMany(count: number): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      const expiresAt = Date.now() + 1_000_000 + index * 1_000
      vi.spyOn(navApi, 'unlockCategory').mockResolvedValue({ token: `token-${index}`, expiresAt })
      vi.spyOn(navApi, 'bootstrap').mockResolvedValue(BOOTSTRAP)
      await useNavStore.getState().unlock(`cat-${index}`, 'password')
    }
  }

  it('keeps only as many unlocks as the server reads back', async () => {
    await unlockMany(NAV_LIMITS.unlockTokens + 5)
    const unlocks = useNavStore.getState().unlocks
    expect(Object.keys(unlocks)).toHaveLength(NAV_LIMITS.unlockTokens)
    // The twenty with the furthest expiry, not the twenty unlocked first: the server takes the head of the
    // list it is sent, so keeping the oldest silently dropped whichever folder had just been opened.
    expect(unlocks[`cat-${NAV_LIMITS.unlockTokens + 4}`]).toBeDefined()
    expect(unlocks['cat-0']).toBeUndefined()
    expect(requestTokens(unlocks)).toHaveLength(NAV_LIMITS.unlockTokens)
  })

  it('drops an unlock once the server has expired it', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2000))
    vi.spyOn(navApi, 'unlockCategory').mockResolvedValue({ token: 'soon-gone', expiresAt: 5000 })
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(BOOTSTRAP)
    await useNavStore.getState().unlock('cat-x', 'password')
    expect(useNavStore.getState().unlocks['cat-x']).toBeDefined()

    vi.setSystemTime(new Date(9000))
    await useNavStore.getState().load(true)
    expect(useNavStore.getState().unlocks['cat-x']).toBeUndefined()
  })

  it('keeps the unlock token when the follow-up refresh fails', async () => {
    vi.spyOn(navApi, 'unlockCategory').mockResolvedValue({ token: 'keep-me', expiresAt: Date.now() + 60_000 })
    vi.spyOn(navApi, 'bootstrap').mockRejectedValue(new TypeError('Failed to fetch'))
    const refreshed = await useNavStore.getState().unlock('cat-net', 'password')
    expect(refreshed).toBe(false)
    expect(useNavStore.getState().unlocks['cat-net']?.token).toBe('keep-me')
    expect(window.sessionStorage.getItem('inkstone.nav.unlocks.user-1')).toContain('keep-me')
    expect(useNavStore.getState().error).not.toBeNull()
  })

  it('sends unlock tokens with every category write', async () => {
    const token = 'category-token'
    useNavStore.setState({ unlocks: { locked: { token, expiresAt: Date.now() + 60_000 } } })
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(BOOTSTRAP)
    const create = vi.spyOn(navApi, 'createCategory').mockResolvedValue({ category: { id: 'new', name: 'New', icon: 'folder', parentId: null, hasPassword: false, passwordMode: 'none', sortOrder: 0, createdAt: 0 } })
    const update = vi.spyOn(navApi, 'updateCategory').mockResolvedValue({ category: { id: 'locked', name: 'Locked', icon: 'folder', parentId: null, hasPassword: true, passwordMode: 'custom', sortOrder: 0, createdAt: 0 } })
    const remove = vi.spyOn(navApi, 'deleteCategory').mockResolvedValue({ ok: true })
    const order = vi.spyOn(navApi, 'orderCategories').mockResolvedValue({ ok: true })

    await useNavStore.getState().createCategory({ name: 'New' })
    await useNavStore.getState().updateCategory('locked', { name: 'Renamed' })
    await useNavStore.getState().deleteCategory('locked', 'fallback')
    await useNavStore.getState().reorderCategories(null, ['locked'])

    expect(create).toHaveBeenCalledWith({ name: 'New' }, [token])
    expect(update).toHaveBeenCalledWith('locked', { name: 'Renamed' }, [token])
    expect(remove).toHaveBeenCalledWith('locked', 'fallback', [token])
    expect(order).toHaveBeenCalledWith(null, ['locked'], [token])
  })

  it('ignores a stale bootstrap from the previous account', async () => {
    let resolveA: ((value: NavBootstrap) => void) | undefined
    let resolveB: ((value: NavBootstrap) => void) | undefined
    vi.spyOn(navApi, 'bootstrap')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveB = resolve }))
    const first = useNavStore.getState().load(true)
    useSession.setState({ user: { ...USER, id: 'user-2', username: 'user-2' } })
    const second = useNavStore.getState().load(true)
    resolveB?.({ ...BOOTSTRAP, counts: { total: 2, byCategory: {} }, links: [
      { id: 'b', title: 'B', url: 'https://b.example.com/', icon: null, description: null, categoryId: 'cat', tags: [], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 0, updatedAt: 0 },
    ] })
    await second
    resolveA?.({ ...BOOTSTRAP, counts: { total: 1, byCategory: {} }, links: [
      { id: 'a', title: 'A', url: 'https://a.example.com/', icon: null, description: null, categoryId: 'cat', tags: [], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 0, updatedAt: 0 },
    ] })
    await first
    expect(useNavStore.getState().links.map((link) => link.title)).toEqual(['B'])
    expect(useNavStore.getState().counts.total).toBe(2)
  })

  it('ignores entries left by the older token-only format', async () => {
    window.sessionStorage.setItem('inkstone.nav.unlocks.user-1', JSON.stringify({ 'cat-old': 'bare-token' }))
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(BOOTSTRAP)
    await useNavStore.getState().load(true)
    expect(useNavStore.getState().unlocks['cat-old']).toBeUndefined()
    expect(requestTokens(useNavStore.getState().unlocks)).toEqual([])
  })

  it('leaves no scan cache or sidebar state behind when the session is cleared', () => {
    window.localStorage.clear()
    const scanned = { 'link-a': { status: 200, ok: true, level: 'ok', durationMs: 5, checkedAt: Date.now() } }
    window.localStorage.setItem('inkstone.nav.linkCheck.user-1', JSON.stringify(scanned))
    window.localStorage.setItem('inkstone.nav.linkCheck.other-account', JSON.stringify(scanned))
    window.localStorage.setItem('inkstone.nav.sidebarHidden.user-1', '1')
    window.localStorage.setItem('unrelated.app.key', 'keep me')
    window.sessionStorage.setItem('inkstone.nav.unlocks.user-1', '[]')

    clearNavSessionState()

    // The scan cache holds bookmark URLs, so it has to go with the session rather than outlive it.
    expect(Object.keys(window.localStorage).filter((key) => key.startsWith('inkstone.nav.'))).toEqual([])
    expect(window.localStorage.getItem('unrelated.app.key')).toBe('keep me')
    expect(window.sessionStorage.getItem('inkstone.nav.unlocks.user-1')).toBeNull()
  })
})
