// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmailAccount, EmailFolder } from '@shared/email/model'
import type { EmailAddress } from '../../src/client/features/email/email-address'
import { api } from '../../src/client/lib/api'
import { t } from '../../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../../src/client/lib/test-render'
import { MailboxPage } from '../../src/client/features/email/MailboxPage'
import { useEmailStore } from '../../src/client/features/email/store'

vi.mock('../../src/client/components/overlay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/components/overlay')>()
  return {
    ...actual,
    prompt: vi.fn(async () => null),
  }
})

const account: EmailAccount = {
  id: 'a1',
  address: 'ada@example.com',
  displayName: 'Ada',
  settings: { signature: { enabled: false, text: '' }, autoDraft: false },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const folders: EmailFolder[] = [
  { id: 'inbox', name: 'Inbox', isDeletable: false, unreadCount: 0, totalCount: 0, parentId: null, color: null, sortOrder: 0 },
]

const address: Extract<EmailAddress, { kind: 'mailbox' | 'search' }> = {
  kind: 'mailbox',
  accountId: account.id,
  folderId: 'inbox',
  messageId: null,
  compose: null,
  draftId: null,
}

const original = useEmailStore.getState()

let view: RenderedElement | null = null

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((node) => node.getAttribute('aria-label') === label)
  if (!found) throw new Error(`no button named ${label}`)
  return found
}

function menuItem(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((node) => node.textContent?.includes(label))
  if (!found) throw new Error(`no menu item named ${label}`)
  return found
}

function searchInput(): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(`input[aria-label="${t('email.search.placeholder')}"]`)
  if (!found) throw new Error('the search field is not on screen')
  return found
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index++) await Promise.resolve()
  })
}

async function nextFrame(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
  })
}

beforeEach(() => {
  useEmailStore.setState(original, true)
  window.history.replaceState(null, '', '/email/accounts/a1/inbox')
  vi.spyOn(api.email, 'listFolders').mockResolvedValue(folders)
  vi.spyOn(api.email, 'listTags').mockResolvedValue([])
  vi.spyOn(api.email, 'listSearches').mockResolvedValue([])
  vi.spyOn(api.email, 'listEmails').mockResolvedValue({ emails: [], totalCount: 0 })
  vi.spyOn(api.email, 'search').mockResolvedValue({ emails: [], totalCount: 0 })
})

afterEach(() => {
  view?.unmount()
  view = null
  useEmailStore.getState().stopPolling()
  vi.restoreAllMocks()
  useEmailStore.setState(original, true)
  window.history.replaceState(null, '', '/')
  document.body.innerHTML = ''
})

describe('the search operator menu', () => {
  it('opens from the empty search field and inserts the chosen operator', async () => {
    view = renderElement(createElement(MailboxPage, { address, account }))
    await settle()

    expect(searchInput().value).toBe('')
    act(() => { button(t('email.search.help')).click() })
    await settle()
    expect(document.querySelector('[role="menu"]')).not.toBeNull()

    act(() => { menuItem(t('email.search.op_from')).click() })
    await settle()
    await nextFrame()

    expect(searchInput().value).toBe('from:')
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(searchInput())
  })

  it('swaps the help button for the clear button once the field holds text', async () => {
    view = renderElement(createElement(MailboxPage, { address, account }))
    await settle()

    const input = searchInput()
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, 'invoice')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()

    expect(searchInput().value).toBe('invoice')
    expect([...document.querySelectorAll('button')].some((node) => node.getAttribute('aria-label') === t('email.search.help'))).toBe(false)
    expect(button(t('email.search.clear'))).not.toBeNull()
  })
})
