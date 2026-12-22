// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EmailAccount } from '@shared/email/model'
import { renderElement, type RenderedElement } from '../../src/client/lib/test-render'
import { MailboxLayout } from '../../src/client/features/email/MailboxLayout'

const account = {
  id: 'a1',
  address: 'me@example.com',
  displayName: 'Me',
  createdAt: '2026-01-01T00:00:00.000Z',
  settings: { inbox: { threadView: true, readOnOpen: 'thread', undoSeconds: 9, trashRetentionDays: 30, shortcuts: true } },
} as EmailAccount

function layout(showPane: boolean, listPane: ReactNode = listContent(), pane: ReactNode = paneContent()): Parameters<typeof MailboxLayout>[0] {
  return {
    actionError: null,
    foldersError: null,
    onClearActionError: vi.fn(),
    onRetryFolders: vi.fn(),
    desktop: false,
    navCollapsed: false,
    navWidth: 240,
    onNavWidthChange: vi.fn(),
    listCollapsed: false,
    listWidth: 360,
    onListWidthChange: vi.fn(),
    accounts: [account],
    account,
    folders: [],
    folderId: 'inbox',
    onSelectFolder: vi.fn(),
    onExpandNav: vi.fn(),
    onManageAccounts: vi.fn(),
    sidebar: () => null,
    listPane,
    pane,
    showPane,
    assistantDockOpen: false,
    assistantContext: {
      accountId: 'a1',
      address: 'me@example.com',
      folderId: 'inbox',
      messageId: null,
      threadId: null,
      subject: null,
      sender: null,
      recipient: null,
      date: null,
      snippet: null,
      threadCount: null,
    },
    overlays: null,
  }
}

function listContent(): ReactNode {
  return createElement('section', null,
    createElement('h2', null, 'List title'),
    createElement('button', { type: 'button', 'data-email-open': '', 'data-email-id': 'm1' }, 'First row'),
  )
}

function paneContent(): ReactNode {
  return createElement('section', null,
    createElement('h1', null, 'Message title'),
    createElement('button', { type: 'button' }, 'Reply'),
  )
}

let view: RenderedElement | null = null

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

describe('single-column mailbox focus handling', () => {
  it('moves focus into the open pane and back to the list region', () => {
    view = renderElement(createElement(MailboxLayout, layout(false)))
    const row = document.querySelector<HTMLButtonElement>('[data-email-open]')!
    row.focus()
    expect(document.activeElement).toBe(row)

    view.rerender(createElement(MailboxLayout, layout(true)))
    act(() => {})
    expect(document.activeElement?.textContent).toBe('Message title')

    view.rerender(createElement(MailboxLayout, layout(false)))
    act(() => {})
    expect(document.querySelector('[data-email-list-region]')?.contains(document.activeElement)).toBe(true)
  })

  it('leaves desktop focus alone when the pane visibility changes', () => {
    const base = layout(false)
    view = renderElement(createElement(MailboxLayout, { ...base, desktop: true }))
    const row = document.querySelector<HTMLButtonElement>('[data-email-open]')!
    row.focus()
    view.rerender(createElement(MailboxLayout, { ...layout(false), desktop: true }))
    act(() => {})
    expect(document.activeElement).toBe(row)
  })
})