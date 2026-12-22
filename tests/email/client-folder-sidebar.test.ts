// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmailFolder } from '@shared/email/model'
import type { EmailSavedSearch } from '@shared/email/searches'
import { renderElement } from '../../src/client/lib/test-render'
import { t } from '../../src/client/lib/i18n'
import { useUi } from '../../src/client/store/ui'
import { confirm, prompt } from '../../src/client/components/overlay'
import { FolderSidebar, FolderSidebarRail } from '../../src/client/features/email/FolderSidebar'
import { EmailSidebarTabs } from '../../src/client/features/email/EmailSidebarTabs'

vi.mock('../../src/client/components/overlay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/components/overlay')>()
  return {
    ...actual,
    prompt: vi.fn(async () => null),
    confirm: vi.fn(async () => false),
  }
})

const folders: EmailFolder[] = [
  { id: 'inbox', name: 'Inbox', isDeletable: false, unreadCount: 3, totalCount: 3, parentId: null, color: null, sortOrder: 0 },
  { id: 'sent', name: 'Sent', isDeletable: false, unreadCount: 0, totalCount: 4, parentId: null, color: null, sortOrder: 0 },
  { id: 'draft', name: 'Drafts', isDeletable: false, unreadCount: 1, totalCount: 1, parentId: null, color: null, sortOrder: 0 },
  { id: 'archive', name: 'Archive', isDeletable: false, unreadCount: 0, totalCount: 0, parentId: null, color: null, sortOrder: 0 },
  { id: 'trash', name: 'Trash', isDeletable: false, unreadCount: 0, totalCount: 0, parentId: null, color: null, sortOrder: 0 },
  { id: 'work', name: 'Work', isDeletable: true, unreadCount: 2, totalCount: 2, parentId: null, color: '#3b82f6', sortOrder: 0 },
  { id: 'projects', name: 'Projects', isDeletable: true, unreadCount: 0, totalCount: 0, parentId: 'work', color: null, sortOrder: 0 },
]

const uiOriginal = useUi.getState()

const savedSearches: EmailSavedSearch[] = [
  { id: 's-invoices', name: 'Invoices', query: 'from:billing is:unread', createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 's-team', name: 'Team', query: 'tag:team', createdAt: '2026-01-02T00:00:00.000Z' },
]

beforeEach(() => {
  vi.mocked(prompt).mockReset()
  vi.mocked(prompt).mockResolvedValue(null)
  vi.mocked(confirm).mockReset()
  vi.mocked(confirm).mockResolvedValue(false)
})

afterEach(() => {
  useUi.setState(uiOriginal, true)
  document.body.innerHTML = ''
})

function sidebarProps(overrides: Record<string, unknown> = {}) {
  return {
    accountId: 'acc-1',
    folders,
    activeFolderId: 'inbox',
    activeSystemSearch: null,
    onSelectSystemSearch: vi.fn(),
    onSelect: vi.fn(),
    onCreate: vi.fn(async (_name: string, _parentId: string | null) => undefined),
    onRename: vi.fn(async (_id: string, _name: string) => undefined),
    onColor: vi.fn(async (_id: string, _color: string | null) => undefined),
    onMove: vi.fn(async (_id: string, _parentId: string | null) => undefined),
    onDelete: vi.fn(async (_id: string) => undefined),
    onDropMessages: vi.fn(),
    onDropTagMessages: vi.fn(),
    tags: [],
    tagsStatus: 'ready' as const,
    tagsError: null,
    activeTagName: null,
    onSelectTag: vi.fn(),
    onReloadTags: vi.fn(async () => undefined),
    searches: [],
    searchesStatus: 'ready' as const,
    searchesError: null,
    activeSearchQuery: null,
    onSelectSearch: vi.fn(),
    onSaveCurrentSearch: vi.fn(),
    onRenameSearch: vi.fn(async (_id: string, _name: string) => undefined),
    onDeleteSearch: vi.fn(async (_id: string) => undefined),
    onReloadSearches: vi.fn(async () => undefined),
    onCompose: vi.fn(),
    ...overrides,
  }
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((node) => node.getAttribute('aria-label') === label)
  if (!found) throw new Error(`no button named ${label}`)
  return found
}

function treeRow(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button[data-tree-row]')]
    .find((node) => node.textContent?.includes(label))
  if (!found) throw new Error(`no tree row named ${label}`)
  return found
}

function maybeTreeRow(label: string): HTMLButtonElement | null {
  return [...document.querySelectorAll<HTMLButtonElement>('button[data-tree-row]')]
    .find((node) => node.textContent?.includes(label)) ?? null
}

function savedSearchRow(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button[data-email-search-row]')]
    .find((node) => node.textContent?.includes(label))
  if (!found) throw new Error(`no saved search row named ${label}`)
  return found
}

function menuItem(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((node) => node.textContent?.trim() === label)
  if (!found) throw new Error(`no menu item named ${label}`)
  return found
}

function openRowMenu(row: HTMLButtonElement): void {
  act(() => {
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 24, clientY: 24 }))
  })
}

function openTab(tab: string): void {
  const button = document.querySelector<HTMLButtonElement>(`[data-email-sidebar-tab="${tab}"]`)
  if (!button) throw new Error(`no sidebar tab named ${tab}`)
  act(() => button.click())
}

describe('the collapsed folder rail', () => {
  it('offers the folders and the unread count, and expands from its own button', () => {
    const onSelect = vi.fn()
    const onExpand = vi.fn()
    const view = renderElement(createElement(FolderSidebarRail, {
      folders,
      activeFolderId: 'inbox',
      onSelect,
      onExpand,
    }))
    expect(button(t('sidebar.expand_navigation'))).toBeTruthy()
    const inbox = button(`${t('email.folder.inbox')} · 3`)
    expect(inbox.getAttribute('aria-current')).toBe('page')
    act(() => { inbox.click() })
    expect(onSelect).toHaveBeenCalledWith('inbox')
    act(() => { button(t('sidebar.expand_navigation')).click() })
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(maybeTreeRow('Work')).toBeNull()
    view.unmount()
  })

  it('collapses from the expanded sidebar and does not offer a second expand button there', () => {
    const onCollapse = vi.fn()
    const view = renderElement(createElement(FolderSidebar, sidebarProps({ onCollapse })))
    expect(() => button(t('sidebar.expand_navigation'))).toThrow()
    act(() => { button(t('sidebar.collapse_navigation')).click() })
    expect(onCollapse).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('keeps the collapse state and width in the layout store', () => {
    expect(useUi.getState().emailNavCollapsed).toBe(false)
    act(() => { useUi.getState().toggleEmailNav() })
    expect(useUi.getState().emailNavCollapsed).toBe(true)
    act(() => { useUi.getState().setLayout({ emailNavWidth: 300 }) })
    expect(useUi.getState().emailNavWidth).toBe(300)
    expect(useUi.getState().emailListCollapsed).toBe(false)
    act(() => { useUi.getState().toggleEmailList() })
    expect(useUi.getState().emailListCollapsed).toBe(true)
  })
})

describe('the nested folder tree', () => {
  it('shows the folder total, with the unread share when there is one', () => {
    const view = renderElement(createElement(FolderSidebar, sidebarProps()))
    const inbox = document.querySelector<HTMLElement>('[data-email-folder-row="inbox"]')
    const sent = document.querySelector<HTMLElement>('[data-email-folder-row="sent"]')
    expect(inbox?.textContent).toContain('3/3')
    expect(sent?.textContent).toContain('4')
    expect(inbox?.querySelector('span[aria-label]')?.getAttribute('aria-label'))
      .toBe(t('email.folder.counts_unread', { total: 3, unread: 3 }))
    expect(sent?.querySelector('span[aria-label]')?.getAttribute('aria-label'))
      .toBe(t('email.folder.counts_total', { total: 4 }))
    view.unmount()
  })

  it('keeps children hidden until their branch expands and applies the level', () => {
    const props = sidebarProps()
    const view = renderElement(createElement(FolderSidebar, props))
    expect(treeRow(t('email.folder.inbox')).closest('[role="treeitem"]')?.getAttribute('aria-level')).toBe('1')
    expect(maybeTreeRow('Projects')).toBeNull()
    const work = treeRow('Work')
    expect(work.closest('[role="treeitem"]')?.getAttribute('aria-expanded')).toBe('false')
    act(() => { button(t('email.folder.expand', { name: 'Work' })).click() })
    const child = treeRow('Projects')
    expect(child.closest('[role="treeitem"]')?.getAttribute('aria-level')).toBe('2')
    act(() => { child.click() })
    expect(props.onSelect).toHaveBeenCalledWith('projects')
    view.unmount()
  })

  it('expands the ancestors of the folder already open', () => {
    const view = renderElement(createElement(FolderSidebar, sidebarProps({ activeFolderId: 'projects' })))
    const child = treeRow('Projects')
    expect(child.getAttribute('aria-current')).toBe('page')
    expect(child.closest('[role="treeitem"]')?.getAttribute('aria-level')).toBe('2')
    view.unmount()
  })

  it('offers subfolder creation with the parent id from the row menu', async () => {
    const props = sidebarProps()
    vi.mocked(prompt).mockResolvedValue('Child')
    const view = renderElement(createElement(FolderSidebar, props))
    openRowMenu(treeRow('Work'))
    expect(menuItem(t('email.folder.new_child'))).toBeTruthy()
    expect(menuItem(t('email.folder.rename'))).toBeTruthy()
    expect(menuItem(t('email.folder.delete'))).toBeTruthy()
    await act(async () => {
      menuItem(t('email.folder.new_child')).click()
      for (let index = 0; index < 10; index++) await Promise.resolve()
    })
    expect(props.onCreate).toHaveBeenCalledWith('Child', 'work')
    view.unmount()
  })

  it('keeps system folders to the subfolder action and opens the menu with Shift+F10', () => {
    const view = renderElement(createElement(FolderSidebar, sidebarProps()))
    openRowMenu(treeRow(t('email.folder.inbox')))
    expect(menuItem(t('email.folder.new_child'))).toBeTruthy()
    const rename = [...document.querySelectorAll('[role="menuitem"]')]
      .some((node) => node.textContent?.trim() === t('email.folder.rename'))
    expect(rename).toBe(false)
    act(() => { document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click() })
    expect(document.querySelector('[role="menu"]')).toBeNull()

    const inbox = treeRow(t('email.folder.inbox'))
    act(() => {
      inbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }))
    })
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    expect(document.activeElement?.getAttribute('role')).toBe('menuitem')
    view.unmount()
  })

  it('opens the Important and Follow up views above the custom folders', () => {
    const onSelectSystemSearch = vi.fn()
    const view = renderElement(createElement(FolderSidebar, sidebarProps({
      activeSystemSearch: 'important',
      onSelectSystemSearch,
    })))
    const important = document.querySelector<HTMLButtonElement>('button[data-email-view="important"]')!
    const followUp = document.querySelector<HTMLButtonElement>('button[data-email-view="followup"]')!
    expect(important.textContent).toContain(t('email.folder.important'))
    expect(followUp.textContent).toContain(t('email.folder.follow_up'))
    expect(important.getAttribute('aria-current')).toBe('page')
    expect(followUp.getAttribute('aria-current')).toBeNull()
    expect(important.compareDocumentPosition(treeRow('Work')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    act(() => { important.click() })
    expect(onSelectSystemSearch).toHaveBeenCalledWith('is:important')
    act(() => { followUp.click() })
    expect(onSelectSystemSearch).toHaveBeenCalledWith('is:followup')
    view.unmount()
  })
})

describe('the tabbed sidebar', () => {
  it('opens on folders and reaches the other sections through the tab strip', () => {
    const view = renderElement(createElement(FolderSidebar, sidebarProps({
      searches: savedSearches,
      tags: [{ id: 't-1', name: 'work', color: null, count: 1 }],
    })))
    expect(treeRow(t('email.folder.inbox'))).toBeTruthy()
    openTab('tags')
    expect(document.querySelector(`nav[aria-label="${t('email.a11y.tags')}"]`)).not.toBeNull()
    openTab('searches')
    expect(savedSearchRow('Invoices')).toBeTruthy()
    openTab('folders')
    expect(treeRow(t('email.folder.inbox'))).toBeTruthy()
    view.unmount()
  })

  it('starts a new message from the sidebar', () => {
    const onCompose = vi.fn()
    const view = renderElement(createElement(FolderSidebar, sidebarProps({ onCompose })))
    const compose = [...document.querySelectorAll('button')]
      .find((node) => node.textContent?.trim() === t('email.compose.title_new'))!
    act(() => { compose.click() })
    expect(onCompose).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('reveals the folder filter from its toolbar icon', () => {
    const view = renderElement(createElement(FolderSidebar, sidebarProps()))
    expect(document.querySelector<HTMLInputElement>(`input[aria-label="${t('email.a11y.folders')}"]`)).toBeNull()
    act(() => { button(t('email.sidebar.filter_folders')).click() })
    const box = document.querySelector<HTMLInputElement>(`input[aria-label="${t('email.a11y.folders')}"]`)
    expect(box).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(box!, 'projects')
      box!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(maybeTreeRow('Projects')).not.toBeNull()
    expect(maybeTreeRow(t('email.folder.inbox'))).toBeNull()
    view.unmount()
  })

  it('names every sidebar destination and keeps the two groups visible', () => {
    const view = renderElement(createElement(FolderSidebar, sidebarProps()))
    const tabs = [...document.querySelectorAll<HTMLElement>('[role="tab"]')]
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      t('email.sidebar.tab_folders'),
      t('email.sidebar.tab_tags'),
      t('email.sidebar.tab_favorites'),
      t('email.sidebar.tab_searches'),
      t('email.sidebar.tab_contacts'),
      t('email.sidebar.tab_groups'),
    ])
    expect(document.body.textContent).toContain(t('email.sidebar.group_mail'))
    expect(document.body.textContent).toContain(t('email.sidebar.group_people'))
    view.unmount()
  })

  it('selects a destination and marks exactly one tab as current', () => {
    const onSelect = vi.fn()
    const view = renderElement(createElement(EmailSidebarTabs, { active: 'folders', onSelect }))
    expect(document.querySelectorAll('[role="tab"][aria-selected="true"]')).toHaveLength(1)
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-email-sidebar-tab="contacts"]')!.click()
    })
    expect(onSelect).toHaveBeenCalledWith('contacts')
    view.unmount()
  })

  it('labels each tab grid with its visible group heading', () => {
    const onSelect = vi.fn()
    const view = renderElement(createElement(EmailSidebarTabs, { active: 'folders', onSelect }))
    const lists = [...document.querySelectorAll<HTMLElement>('[role="tablist"]')]
    expect(lists).toHaveLength(2)
    expect(lists.map((list) => {
      const label = document.getElementById(list.getAttribute('aria-labelledby') ?? '')
      return label?.textContent?.trim()
    })).toEqual([t('email.sidebar.group_mail'), t('email.sidebar.group_people')])
    const headings = [...document.querySelectorAll<HTMLElement>('[id^="email-sidebar-group-"]')]
    expect(headings.map((heading) => heading.textContent?.trim())).toEqual([
      t('email.sidebar.group_mail'),
      t('email.sidebar.group_people'),
    ])
    expect(headings.every((heading) => heading.getAttribute('aria-hidden') === null)).toBe(true)
    view.unmount()
  })

  it('roves between tabs in two dimensions with arrow, Home and End keys', () => {
    const onSelect = vi.fn()
    const view = renderElement(createElement(EmailSidebarTabs, { active: 'folders', onSelect }))
    const tab = (id: string) => document.querySelector<HTMLButtonElement>(`[data-email-sidebar-tab="${id}"]`)!
    tab('folders').focus()
    const key = (name: string) => {
      act(() => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
      })
    }
    key('ArrowRight')
    expect(document.activeElement).toBe(tab('tags'))
    expect(onSelect).toHaveBeenLastCalledWith('tags')
    key('ArrowDown')
    expect(document.activeElement).toBe(tab('searches'))
    expect(onSelect).toHaveBeenLastCalledWith('searches')
    key('ArrowDown')
    expect(document.activeElement).toBe(tab('searches'))
    key('ArrowLeft')
    expect(document.activeElement).toBe(tab('favorites'))
    key('ArrowUp')
    expect(document.activeElement).toBe(tab('folders'))
    key('End')
    expect(document.activeElement).toBe(tab('searches'))
    key('Home')
    expect(document.activeElement).toBe(tab('folders'))
    expect(tab('folders').tabIndex).toBe(0)
    expect(tab('tags').tabIndex).toBe(-1)
    expect(tab('contacts').tabIndex).toBe(0)
    view.unmount()
  })
})

describe('the saved searches section', () => {
  it('lives in its own tab, marks the current query and opens a saved search', () => {
    const onSelectSearch = vi.fn()
    const view = renderElement(createElement(FolderSidebar, sidebarProps({
      searches: savedSearches,
      activeSearchQuery: 'from:billing is:unread',
      onSelectSearch,
    })))
    openTab('searches')
    const section = document.querySelector<HTMLElement>(`nav[aria-label="${t('email.saved_search.section')}"]`)
    expect(section).not.toBeNull()
    expect(savedSearchRow('Invoices').getAttribute('aria-current')).toBe('page')
    expect(savedSearchRow('Team').getAttribute('aria-current')).toBeNull()

    act(() => { savedSearchRow('Team').click() })
    expect(onSelectSearch).toHaveBeenCalledWith('tag:team')
    view.unmount()
  })

  it('finds custom folders nested under a system folder', () => {
    const view = renderElement(createElement(FolderSidebar, sidebarProps({
      folders: [...folders, { id: 'inbox-child', name: 'Inbox Child', isDeletable: true, unreadCount: 0, totalCount: 0, parentId: 'inbox', color: null, sortOrder: 0 }],
    })))
    act(() => { button(t('email.sidebar.filter_folders')).click() })
    const box = document.querySelector<HTMLInputElement>(`input[aria-label="${t('email.a11y.folders')}"]`)!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(box, 'Inbox Child')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(maybeTreeRow('Inbox Child')).not.toBeNull()
    expect(maybeTreeRow('Inbox')).not.toBeNull()
    view.unmount()
  })

  it('disables the save button outside search and saves the active query', () => {
    const onSaveCurrentSearch = vi.fn()
    const idle = renderElement(createElement(FolderSidebar, sidebarProps({
      searches: savedSearches,
      onSaveCurrentSearch,
    })))
    openTab('searches')
    expect(button(t('email.saved_search.new')).disabled).toBe(true)
    idle.unmount()

    const active = renderElement(createElement(FolderSidebar, sidebarProps({
      searches: savedSearches,
      activeSearchQuery: 'tag:team',
      onSaveCurrentSearch,
    })))
    openTab('searches')
    const save = button(t('email.saved_search.new'))
    expect(save.disabled).toBe(false)
    act(() => { save.click() })
    expect(onSaveCurrentSearch).toHaveBeenCalledTimes(1)
    active.unmount()
  })

  it('renames a saved search from its row menu', async () => {
    const onRenameSearch = vi.fn(async (_id: string, _name: string) => undefined)
    vi.mocked(prompt).mockResolvedValue('Billing')
    const view = renderElement(createElement(FolderSidebar, sidebarProps({
      searches: savedSearches,
      onRenameSearch,
    })))
    openTab('searches')
    openRowMenu(savedSearchRow('Invoices'))
    expect(menuItem(t('email.saved_search.rename'))).toBeTruthy()
    expect(menuItem(t('email.saved_search.delete'))).toBeTruthy()
    await act(async () => {
      menuItem(t('email.saved_search.rename')).click()
      for (let index = 0; index < 10; index++) await Promise.resolve()
    })
    expect(onRenameSearch).toHaveBeenCalledWith('s-invoices', 'Billing')
    view.unmount()
  })

  it('deletes a saved search after confirmation', async () => {
    const onDeleteSearch = vi.fn(async (_id: string) => undefined)
    vi.mocked(confirm).mockResolvedValue(true)
    const view = renderElement(createElement(FolderSidebar, sidebarProps({
      searches: savedSearches,
      onDeleteSearch,
    })))
    openTab('searches')
    openRowMenu(savedSearchRow('Team'))
    await act(async () => {
      menuItem(t('email.saved_search.delete')).click()
      for (let index = 0; index < 10; index++) await Promise.resolve()
    })
    expect(onDeleteSearch).toHaveBeenCalledWith('s-team')
    view.unmount()
  })
})
