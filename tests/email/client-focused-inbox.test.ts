// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmailFolder, EmailSummary } from '@shared/email/model'
import { api } from '../../src/client/lib/api'
import { initI18n, t } from '../../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../../src/client/lib/test-render'
import { MessageList } from '../../src/client/features/email/MessageList'
import { useEmailStore } from '../../src/client/features/email/store'

const original = useEmailStore.getState()

const folders: EmailFolder[] = [
  { id: 'inbox', name: 'Inbox', isDeletable: false, unreadCount: 0, totalCount: 0, parentId: null, color: null, sortOrder: 0 },
  { id: 'archive', name: 'Archive', isDeletable: false, unreadCount: 0, totalCount: 0, parentId: null, color: null, sortOrder: 0 },
]

function message(patch: Partial<EmailSummary> = {}): EmailSummary {
  return {
    id: 'm1',
    folderId: 'inbox',
    subject: 'Quarterly report',
    sender: 'Ada <ada@example.com>',
    recipient: 'me@example.com',
    cc: null,
    bcc: null,
    date: '2026-01-01T10:00:00.000Z',
    read: false,
    starred: false,
    threadId: null,
    snippet: 'The numbers are ready.',
    ...patch,
  }
}

function listProps(overrides: Partial<Parameters<typeof MessageList>[0]> = {}): Parameters<typeof MessageList>[0] {
  return {
    messages: [message()],
    total: 1,
    status: 'ready',
    error: null,
    page: 1,
    refreshing: false,
    searchMode: false,
    query: '',
    folderId: 'inbox',
    folders,
    tags: [],
    selectedId: null,
    selectedIds: new Set<string>(),
    dragEnabled: true,
    density: 'cozy',
    focusFilter: 'all',
    focusedInboxEnabled: true,
    readFilter: 'all',
    onReadFilterChange: vi.fn(),
    onFocusFilterChange: vi.fn(),
    onOpen: vi.fn(),
    onToggleSelect: vi.fn(),
    onSelectAll: vi.fn(),
    onToggleStar: vi.fn(),
    onToggleRead: vi.fn(),
    onMove: vi.fn(),
    onArchive: vi.fn(),
    onTag: vi.fn(),
    onDelete: vi.fn(),
    onRetry: vi.fn(),
    onPage: vi.fn(),
    onReload: vi.fn(),
    onManageTrash: vi.fn(),
    onCompose: vi.fn(),
    ...overrides,
  }
}

let view: RenderedElement | null = null

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  useEmailStore.setState(original, true)
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  useEmailStore.setState(original, true)
})

function labelledGroup(label: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-labelledby]')]
    .find((group) => document.getElementById(group.getAttribute('aria-labelledby') ?? '')?.textContent?.trim() === label) ?? null
}

describe('the focused inbox list control', () => {
  it('labels both filter groups visibly and binds them with aria-labelledby', () => {
    view = renderElement(createElement(MessageList, listProps()))
    const readGroup = labelledGroup(t('email.filter.read_state'))
    const focusGroup = labelledGroup(t('email.focus.filter'))
    expect(readGroup).not.toBeNull()
    expect(focusGroup).not.toBeNull()
    expect(document.body.textContent).toContain(t('email.filter.read_state'))
    expect(document.body.textContent).toContain(t('email.focus.filter'))
    expect(readGroup?.getAttribute('aria-label')).toBeNull()
    expect(focusGroup?.getAttribute('aria-label')).toBeNull()
  })

  it('shows All, Focused and Other on the inbox and reports the chosen filter', () => {
    const onFocusFilterChange = vi.fn()
    view = renderElement(createElement(MessageList, listProps({ onFocusFilterChange })))
    const group = labelledGroup(t('email.focus.filter'))
    expect(group).not.toBeNull()
    const labels = [...group!.querySelectorAll('[role="radio"]')].map((radio) => radio.textContent?.trim())
    expect(labels).toEqual([t('email.focus.all'), t('email.focus.focused'), t('email.focus.other')])
    const other = [...group!.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      .find((radio) => radio.textContent?.trim() === t('email.focus.other'))
    act(() => { other!.click() })
    expect(onFocusFilterChange).toHaveBeenCalledWith('other')
  })

  it('lets both filter groups wrap instead of clipping on narrow screens', () => {
    view = renderElement(createElement(MessageList, listProps()))
    const group = labelledGroup(t('email.focus.filter'))
    const container = group?.parentElement?.parentElement
    expect(container?.className).toContain('flex-wrap')
    expect(container?.className).toContain('h-auto')
    expect(container?.className).toContain('min-h-9')
  })

  it('hides the control on other folders and when the account disables the focused inbox', () => {
    view = renderElement(createElement(MessageList, listProps({ folderId: 'archive' })))
    expect(labelledGroup(t('email.focus.filter'))).toBeNull()
    view.unmount()

    view = renderElement(createElement(MessageList, listProps({ focusedInboxEnabled: false })))
    expect(labelledGroup(t('email.focus.filter'))).toBeNull()
  })

  it('says the list is per message while a filter is on', () => {
    view = renderElement(createElement(MessageList, listProps()))
    expect(document.body.textContent).not.toContain(t('email.list.filter_ungrouped'))
    view.rerender(createElement(MessageList, listProps({ readFilter: 'unread' })))
    expect(document.body.textContent).toContain(t('email.list.filter_ungrouped'))
    view.rerender(createElement(MessageList, listProps({ focusFilter: 'focused' })))
    expect(document.body.textContent).toContain(t('email.list.filter_ungrouped'))
    view.rerender(createElement(MessageList, listProps()))
    expect(document.body.textContent).not.toContain(t('email.list.filter_ungrouped'))
  })

  it('moves focus with j and k and selects with x', () => {
    const onToggleSelect = vi.fn()
    view = renderElement(createElement(MessageList, listProps({
      messages: [message(), message({ id: 'm2', subject: 'Second message' })],
      total: 2,
      onToggleSelect,
    })))
    const rows = [...document.querySelectorAll<HTMLButtonElement>('[data-email-open]')]
    rows[0]!.focus()
    act(() => { rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })) })
    expect(document.activeElement).toBe(rows[1])
    act(() => { rows[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true })) })
    expect(document.activeElement).toBe(rows[0])
    act(() => { rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true })) })
    expect(onToggleSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }), { shiftKey: false })
  })

  it('hides the snippet line in the compact density', () => {
    view = renderElement(createElement(MessageList, listProps({ density: 'compact' })))
    expect(document.body.textContent).not.toContain('The numbers are ready.')
    view.rerender(createElement(MessageList, listProps()))
    expect(document.body.textContent).toContain('The numbers are ready.')
  })

  it('shows a skeleton of placeholder rows while the first page loads', () => {
    view = renderElement(createElement(MessageList, listProps({ messages: [], total: 0, status: 'loading' })))
    const status = document.querySelector<HTMLElement>('[role="status"][aria-busy="true"]')
    expect(status).not.toBeNull()
    expect(status?.querySelectorAll('li')).toHaveLength(7)
    expect(status?.querySelectorAll('.skeleton').length).toBeGreaterThan(0)
    expect(status?.textContent).toContain(t('email.list.loading'))

    view.rerender(createElement(MessageList, listProps({ status: 'ready' })))
    expect(document.querySelector('[role="status"][aria-busy="true"]')).toBeNull()
  })

  it('names the empty view after the chosen focus filter', () => {
    const empty = { messages: [], total: 0 }
    view = renderElement(createElement(MessageList, listProps({ ...empty, focusFilter: 'focused' })))
    expect(document.body.textContent).toContain(t('email.list.empty.focused'))
    view.unmount()

    view = renderElement(createElement(MessageList, listProps({ ...empty, focusFilter: 'other' })))
    expect(document.body.textContent).toContain(t('email.list.empty.other'))
    view.unmount()

    view = renderElement(createElement(MessageList, listProps({ ...empty })))
    expect(document.body.textContent).toContain(t('email.list.empty.inbox'))
  })

  it('passes the read filter to the list call', async () => {
    const list = vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })
    useEmailStore.setState({ readFilter: 'unread' })
    await useEmailStore.getState().loadList('a1', 'inbox')
    expect(list.mock.calls.at(-1)?.[1]?.is_read).toBe('0')
    useEmailStore.setState({ readFilter: 'read' })
    await useEmailStore.getState().loadList('a1', 'inbox')
    expect(list.mock.calls.at(-1)?.[1]?.is_read).toBe('1')
    useEmailStore.setState({ readFilter: 'all' })
    await useEmailStore.getState().loadList('a1', 'inbox')
    expect(list.mock.calls.at(-1)?.[1]?.is_read).toBeUndefined()
  })

  it('restores list scroll after the page data is ready and the list remounts', () => {
    const messages = [message(), message({ id: 'm2', subject: 'Second message' })]
    view = renderElement(createElement(MessageList, listProps({ messages, total: 2 })))
    const list = document.querySelector('ul')!
    list.scrollTop = 140
    act(() => { list.dispatchEvent(new Event('scroll', { bubbles: true })) })
    view.unmount()
    view = renderElement(createElement(MessageList, listProps({ messages: [], total: 0, status: 'loading' })))
    view.rerender(createElement(MessageList, listProps({ messages, total: 2, status: 'ready' })))
    expect(document.querySelector('ul')!.scrollTop).toBe(140)
  })

  it('restores focus to the last focused row after a single-column remount', () => {
    const messages = [message(), message({ id: 'm2', subject: 'Second message' })]
    view = renderElement(createElement(MessageList, listProps({ messages, total: 2, restoreFocusOnMount: true })))
    const rows = [...document.querySelectorAll<HTMLButtonElement>('[data-email-open]')]
    rows[1]!.focus()
    act(() => { rows[1]!.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    view.unmount()
    view = renderElement(createElement(MessageList, listProps({ messages, total: 2, restoreFocusOnMount: true })))
    expect(document.activeElement).toBe(document.querySelectorAll('[data-email-open]')[1])
  })

  it('passes the focus filter to the list call and resets it outside the inbox', async () => {
    const list = vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })
    useEmailStore.getState().setFocusFilter('focused')
    await useEmailStore.getState().loadList('a1', 'inbox', 1, { silent: true })
    expect(list.mock.calls.at(-1)?.[1]).toMatchObject({ folder: 'inbox', focused: '1' })

    useEmailStore.getState().setFocusFilter('other')
    await useEmailStore.getState().loadList('a1', 'inbox', 1, { silent: true })
    expect(list.mock.calls.at(-1)?.[1]).toMatchObject({ folder: 'inbox', focused: '0' })

    useEmailStore.getState().setFocusFilter('focused')
    await useEmailStore.getState().loadList('a1', 'archive', 1, { silent: true })
    expect(list.mock.calls.at(-1)?.[1]?.focused).toBeUndefined()
    expect(useEmailStore.getState().focusFilter).toBe('all')

    await useEmailStore.getState().loadList('a1', 'inbox', 1, { silent: true })
    expect(list.mock.calls.at(-1)?.[1]?.focused).toBeUndefined()
  })
})
