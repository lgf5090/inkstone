// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EmailMessage } from '@shared/email/model'
import { renderElement, type RenderedElement } from '../../src/client/lib/test-render'
import { t } from '../../src/client/lib/i18n'
import { copyText } from '../../src/client/lib/clipboard'
import { ThreadMessage } from '../../src/client/features/email/ThreadMessage'

vi.mock('../../src/client/lib/clipboard', () => ({ copyText: vi.fn(async () => true) }))

const draft: EmailMessage = {
  id: 'd1',
  folderId: 'draft',
  subject: 'Re: Invoice 2041',
  sender: 'owner@example.com',
  recipient: 'Billing Team <billing@example.com>',
  cc: null,
  bcc: null,
  date: '2026-10-24T00:00:00.000Z',
  read: true,
  starred: false,
  threadId: 't1',
  threadCount: 2,
  snippet: 'Thanks for the invoice.',
  deliveryStatus: 'pending',
  body: '<p>Thanks for the invoice.</p>',
  bodySource: 'Thanks for the invoice.',
  inReplyTo: 'm1',
  references: ['m1'],
  messageId: null,
  rawHeaders: [],
  attachments: [],
}

let view: RenderedElement | null = null

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((node) => node.textContent?.trim() === label)
  if (!found) throw new Error(`no button named ${label}`)
  return found
}

describe('an inline draft in a thread', () => {
  it('offers send, edit and discard under its body', () => {
    const onSendDraft = vi.fn()
    const onEditDraft = vi.fn()
    const onDiscardDraft = vi.fn()
    view = renderElement(createElement(ThreadMessage, {
      message: draft,
      expanded: true,
      onToggle: vi.fn(),
      onSendDraft,
      onEditDraft,
      onDiscardDraft,
    }))

    act(() => button(t('email.compose.send')).click())
    expect(onSendDraft).toHaveBeenCalledWith(draft)
    act(() => button(t('email.detail.edit_draft')).click())
    expect(onEditDraft).toHaveBeenCalledWith(draft)
    act(() => button(t('email.detail.discard_draft')).click())
    expect(onDiscardDraft).toHaveBeenCalledWith(draft)
  })

  it('shows the usual header actions only for drafts', () => {
    view = renderElement(createElement(ThreadMessage, {
      message: { ...draft, folderId: 'inbox', recipient: 'owner@example.com' },
      expanded: true,
      onToggle: vi.fn(),
      onSendDraft: vi.fn(),
      onEditDraft: vi.fn(),
      onDiscardDraft: vi.fn(),
    }))
    expect(() => button(t('email.compose.send'))).toThrow()
  })
})

describe('thread recipient details', () => {
  it('keeps cc and bcc behind a details toggle and copies every address', async () => {
    view = renderElement(createElement(ThreadMessage, {
      message: {
        ...draft,
        folderId: 'inbox',
        recipient: 'Me <me@example.com>',
        cc: 'Copy <cc@example.com>',
        bcc: 'Blind <bcc@example.com>',
      },
      expanded: true,
      onToggle: vi.fn(),
    }))
    const toggle = button(t('email.detail.show_details'))
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(panel.hidden).toBe(true)

    act(() => toggle.click())
    expect(panel.hidden).toBe(false)

    await act(async () => button(t('email.detail.copy_recipients')).click())
    expect(copyText).toHaveBeenCalledWith('me@example.com, cc@example.com, bcc@example.com')

    act(() => button(t('email.detail.hide_details')).click())
    expect(panel.hidden).toBe(true)
  })
})

describe('thread unsubscribe actions', () => {
  const oneClickMessage: EmailMessage = {
    ...draft,
    folderId: 'inbox',
    rawHeaders: [
      { key: 'List-Unsubscribe', value: '<mailto:unsubscribe@example.com?subject=unsubscribe>, <https://example.com/remove>' },
      { key: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' },
    ],
  }

  it('renders a keyboard-reachable link outside the thread toggle', () => {
    view = renderElement(createElement(ThreadMessage, {
      message: oneClickMessage,
      expanded: false,
      onToggle: vi.fn(),
    }))
    const link = view.container.querySelector<HTMLAnchorElement>(`a[href="https://example.com/remove"]`)
    expect(link).not.toBeNull()
    expect(link?.closest('button')).toBeNull()
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer')
    expect(view.container.textContent).toContain('example.com')
    act(() => { link!.focus() })
    expect(document.activeElement).toBe(link)
  })

  it('runs one-click unsubscribe on the server and falls back to the link when it fails', async () => {
    const onUnsubscribe = vi.fn().mockResolvedValue(false)
    view = renderElement(createElement(ThreadMessage, {
      message: oneClickMessage,
      expanded: false,
      onToggle: vi.fn(),
      onUnsubscribe,
    }))
    expect(view.container.querySelector<HTMLAnchorElement>('a[href="https://example.com/remove"]')).toBeNull()

    await act(async () => button(t('email.detail.unsubscribe_one_click')).click())

    expect(onUnsubscribe).toHaveBeenCalledWith(oneClickMessage, 'https://example.com/remove')
    const link = view.container.querySelector<HTMLAnchorElement>('a[href="https://example.com/remove"]')
    expect(link).not.toBeNull()
    expect(link?.textContent).toContain(t('email.detail.unsubscribe'))
  })

  it('shows the completed state after the server accepts the request', async () => {
    view = renderElement(createElement(ThreadMessage, {
      message: oneClickMessage,
      expanded: false,
      onToggle: vi.fn(),
      onUnsubscribe: vi.fn().mockResolvedValue(true),
    }))

    await act(async () => button(t('email.detail.unsubscribe_one_click')).click())

    expect(view.container.textContent).toContain(t('email.detail.unsubscribed'))
  })

  it('marks a display name that claims another address', () => {
    view = renderElement(createElement(ThreadMessage, {
      message: { ...draft, folderId: 'inbox', sender: '"Billing <billing@paypa1.com>" <notice@paypal.com>' },
      expanded: false,
      onToggle: vi.fn(),
    }))
    expect(view.container.textContent).toContain(t('email.auth.careful_display_name'))
  })
})
