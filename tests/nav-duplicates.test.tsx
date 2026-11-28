// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NAV_SETTINGS, type NavBootstrap, type NavCategory, type NavLink } from '../src/shared/nav/model'
import { NavDuplicatesModal } from '../src/client/features/nav/NavDuplicatesModal'
import { navApi } from '../src/client/features/nav/api'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'
import { ConfirmHost } from '../src/client/components/overlay'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

const category: NavCategory = { id: 'a'.repeat(26), name: 'Tools', icon: 'folder', parentId: null, hasPassword: false, passwordMode: 'none', sortOrder: 0, createdAt: 1 }
const first: NavLink = { id: 'b'.repeat(26), title: 'First', url: 'https://example.com/path?utm_source=a', icon: null, description: null, categoryId: category.id, tags: [], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1, updatedAt: 1 }
const second: NavLink = { ...first, id: 'c'.repeat(26), title: 'Second', url: 'http://example.com/path', sortOrder: 1 }
const bootstrap: NavBootstrap = { categories: [category], links: [], visits: {}, settings: DEFAULT_NAV_SETTINGS, webdav: { url: '', username: '', hasPassword: false }, counts: { total: 0, byCategory: {} }, serverTime: 1 }
let rendered: RenderedElement | null = null

async function flush(): Promise<void> { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
function click(element: Element): void { act(() => { (element as HTMLElement).click() }) }
function button(text: string, root: Element | Document = document): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === text)
  if (!found) throw new Error(`No button ${text}`)
  return found
}

beforeAll(async () => { await initI18n() })
beforeEach(() => {
  vi.restoreAllMocks()
  useSession.setState({ user: { id: 'user-1' } as never })
  useNavStore.setState({ categories: [category], unlocks: {} })
  vi.spyOn(navApi, 'bootstrap').mockResolvedValue(bootstrap)
})
afterEach(() => { rendered?.unmount(); rendered = null; vi.restoreAllMocks() })

describe('duplicate dashboard', () => {
  it('keeps the selected link and deletes only the other semantic duplicates', async () => {
    const duplicates = vi.spyOn(navApi, 'duplicates')
      .mockResolvedValueOnce({ groups: [{ key: 'http://example.com/path', links: [first, second] }] })
      .mockResolvedValueOnce({ groups: [] })
    const batch = vi.spyOn(navApi, 'batch').mockResolvedValue({ deleted: 1, failed: [] })
    rendered = renderElement(<><NavDuplicatesModal open onClose={() => {}} /><ConfirmHost /></>)
    await flush()
    const select = document.querySelector('select')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
      setter.call(select, second.id)
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    click(button(t('nav.duplicates.merge')))
    const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')]
    click(button(t('nav.delete'), dialogs.at(-1)!))
    await flush()
    await flush()
    expect(batch).toHaveBeenCalledWith({ action: 'delete', ids: [first.id] }, [])
    expect(duplicates).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain(t('nav.duplicates.empty'))
  })
})
