// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NAV_SETTINGS, type NavBootstrap, type NavCategory, type NavLink } from '../src/shared/nav/model'
import { NavTrashModal } from '../src/client/features/nav/NavTrashModal'
import { navApi } from '../src/client/features/nav/api'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

const category: NavCategory = { id: 'a'.repeat(26), name: 'Tools', icon: 'folder', parentId: null, hasPassword: false, passwordMode: 'none', sortOrder: 0, createdAt: 1 }
const link: NavLink = { id: 'b'.repeat(26), title: 'Deleted link', url: 'https://example.com/deleted', icon: null, description: null, categoryId: category.id, tags: ['saved'], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1, updatedAt: 1 }
const bootstrap: NavBootstrap = { categories: [category], links: [], visits: {}, settings: DEFAULT_NAV_SETTINGS, webdav: { url: '', username: '', hasPassword: false }, counts: { total: 0, byCategory: {} }, serverTime: 1 }
let rendered: RenderedElement | null = null

async function flush(): Promise<void> { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }

beforeAll(async () => { await initI18n() })
beforeEach(() => {
  vi.restoreAllMocks()
  useSession.setState({ user: { id: 'user-1' } as never })
  useNavStore.setState({ categories: [category], unlocks: {} })
  vi.spyOn(navApi, 'bootstrap').mockResolvedValue(bootstrap)
})
afterEach(() => { rendered?.unmount(); rendered = null; vi.restoreAllMocks() })

describe('navigation trash', () => {
  it('restores a deleted link and refreshes both the library and trash', async () => {
    const trash = vi.spyOn(navApi, 'trash')
      .mockResolvedValueOnce({ entries: [{ link, deletedAt: Date.now(), visit: { lastVisitedAt: 1, visitCount: 2 } }] })
      .mockResolvedValueOnce({ entries: [] })
    const restore = vi.spyOn(navApi, 'restoreTrash').mockResolvedValue({ link })
    rendered = renderElement(<NavTrashModal open onClose={() => {}} />)
    await flush()
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === t('nav.trash.restore'))
    if (!button) throw new Error('No restore button')
    act(() => button.click())
    await flush()
    await flush()
    expect(restore).toHaveBeenCalledWith(link.id, undefined, [])
    expect(trash).toHaveBeenCalledTimes(2)
    expect(navApi.bootstrap).toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('nav.trash.empty'))
  })
})
