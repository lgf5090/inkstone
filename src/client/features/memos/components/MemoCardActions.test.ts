// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NoteLockSession } from '@shared/crypto'
import type { Memo, MemoPatchInput } from '@shared/memos/types'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { useUi } from '../../../store/ui'
import { memoHasSession, openMemoBody, useMemoLock } from '../memo-lock'
import { MEMO_QUERY_DEFAULTS, useMemos } from '../state'
import { MemoCardActions } from './MemoCardActions'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  remove: vi.fn(),
  restore: vi.fn(),
  comments: { list: vi.fn(), create: vi.fn() },
  relations: { get: vi.fn(), put: vi.fn() },
  reactions: { list: vi.fn(), upsert: vi.fn(), delete: vi.fn() },
  views: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), validate: vi.fn() },
  preferences: { get: vi.fn(), patch: vi.fn() },
  spaces: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  attachments: { list: vi.fn(), upload: vi.fn(), delete: vi.fn(), batchDelete: vi.fn(), prune: vi.fn() },
  shares: { list: vi.fn(), create: vi.fn(), delete: vi.fn() },
}))

vi.mock('../api', () => ({ memosApi: api }))

function memo(overrides: Partial<Memo> = {}): Memo {
  return {
    id: 'memo-1',
    content: 'first memo',
    title: '',
    snippet: '',
    tags: [],
    visibility: 'private',
    state: 'normal',
    pinned: false,
    spaceId: null,
    parentId: null,
    location: null,
    properties: {
      hasLink: false,
      hasCode: false,
      hasTaskList: false,
      hasIncompleteTasks: false,
      hasLocation: false,
    },
    attachments: [],
    reactions: [],
    relations: [],
    commentCount: 0,
    rev: 1,
    encrypted: false,
    contentCipher: '',
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  }
}

let view: RenderedElement | null = null

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  })
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function waitFor(assertion: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(assertion, { timeout: 5_000 })
  })
}

function menuTrigger(): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(`button[aria-label="${t('memos.card.actions')}"]`)
  if (!found) throw new Error('no memo actions trigger')
  return found
}

function menuItem(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((button) => button.textContent?.includes(text))
  if (!found) throw new Error(`no menu item ${text}`)
  return found
}

function buttonNamed(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent?.trim() === text)
  if (!found) throw new Error(`no button named ${text}`)
  return found
}

async function enterPassphrase(value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="password"]')
  if (!input) throw new Error('no passphrase input')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function seal(passphrase: string, plaintext: string): Promise<string> {
  return (await NoteLockSession.create(passphrase)).seal(plaintext)
}

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto)
})

beforeEach(async () => {
  await initI18n()
  localStorage.clear()
  sessionStorage.clear()
  useMemos.getState().reset()
  useMemos.setState({ items: [], status: 'ready', query: { ...MEMO_QUERY_DEFAULTS } })
  useUi.setState({ toasts: [] })
  useMemoLock.setState({ userId: null, passphrase: null, sessions: {}, unlockedAt: {}, plaintext: {} })
  useMemoLock.getState().hydrate('user-1')
  vi.clearAllMocks()
  api.spaces.list.mockResolvedValue({ spaces: [] })
  api.preferences.get.mockResolvedValue({ defaultVisibility: 'private' })
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
})

describe('memo card cipher actions', () => {
  it('seals through a ciphertext-only patch and leaves the memo locked', async () => {
    const item = memo({ content: 'seal me #private-tag' })
    api.patch.mockImplementation(async (_id: string, input: MemoPatchInput) => ({
      ...item,
      rev: 2,
      content: '',
      encrypted: true,
      contentCipher: input.contentCipher ?? '',
      tags: input.tags ?? [],
    }))
    view = renderElement(createElement(MemoCardActions, { memo: item }))
    click(menuTrigger())
    click(menuItem(t('memos.cipher.seal')))
    await flush()
    await enterPassphrase('seal passphrase')
    click(buttonNamed(t('memos.cipher.seal_confirm')))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))

    const input = api.patch.mock.calls[0]![1] as MemoPatchInput
    expect(input.encrypted).toBe(true)
    expect(input).not.toHaveProperty('content')
    expect(input.tags).toEqual(['private-tag'])
    expect(await openMemoBody('seal passphrase', input.contentCipher!)).toBe(item.content)
    expect(memoHasSession(item.id)).toBe(false)
    expect(useMemoLock.getState().passphrase).toBeNull()
  })

  it('removes a seal with that memo session after another passphrase was used', async () => {
    const firstCipher = await seal('first passphrase', 'first body')
    const secondCipher = await seal('second passphrase', 'second body')
    await useMemoLock.getState().unlockWithPassphrase('memo-1', firstCipher, 'first passphrase', 30)
    await useMemoLock.getState().unlockWithPassphrase('memo-2', secondCipher, 'second passphrase', 30)
    const item = memo({ encrypted: true, content: '', contentCipher: firstCipher })
    api.patch.mockResolvedValue({ ...item, rev: 2, encrypted: false, content: 'first body', contentCipher: '' })
    view = renderElement(createElement(MemoCardActions, { memo: item }))
    click(menuTrigger())
    click(menuItem(t('memos.cipher.unseal')))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))

    expect(api.patch).toHaveBeenCalledWith('memo-1', { rev: 1, encrypted: false, content: 'first body' })
    expect(memoHasSession('memo-1')).toBe(false)
    expect(memoHasSession('memo-2')).toBe(true)
    expect(await openMemoBody('second passphrase', secondCipher)).toBe('second body')
  })

  it('requires a passphrase dialog for a locked memo even when another memo is unlocked', async () => {
    const firstCipher = await seal('first passphrase', 'first body')
    const secondCipher = await seal('second passphrase', 'second body')
    await useMemoLock.getState().unlockWithPassphrase('memo-2', secondCipher, 'second passphrase', 30)
    const item = memo({ encrypted: true, content: '', contentCipher: firstCipher })
    api.patch.mockResolvedValue({ ...item, rev: 2, encrypted: false, content: 'first body', contentCipher: '' })
    view = renderElement(createElement(MemoCardActions, { memo: item }))
    click(menuTrigger())
    click(menuItem(t('memos.cipher.unseal')))
    await flush()

    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="password"]')
    expect(input?.value).toBe('')
    expect(api.patch).not.toHaveBeenCalled()
    await enterPassphrase('first passphrase')
    click(buttonNamed(t('memos.cipher.unseal_confirm')))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(api.patch).toHaveBeenCalledWith('memo-1', { rev: 1, encrypted: false, content: 'first body' })
  })
})
