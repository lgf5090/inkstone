// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorView } from '@codemirror/view'
import { NoteLockSession } from '@shared/crypto'
import type { Memo, MemoCreateInput, MemoPatchInput } from '@shared/memos/types'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { useUi } from '../../../store/ui'
import { openMemoBody, useMemoLock } from '../memo-lock'
import { MEMO_QUERY_DEFAULTS, useMemos } from '../state'
import { MemoComposer } from './MemoComposer'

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

function setEditorValue(root: HTMLElement, value: string): void {
  const dom = root.querySelector<HTMLElement>('.cm-editor')
  const editor = dom ? EditorView.findFromDOM(dom) : null
  if (!editor) throw new Error('no memo editor')
  act(() => {
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } })
  })
}

function buttonLabelled(container: HTMLElement, label: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!found) throw new Error(`no button labelled ${label}`)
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
  api.preferences.get.mockResolvedValue({
    defaultVisibility: 'private',
    enableDoubleClickEdit: true,
    saveMediaMetadata: true,
    reactions: [],
    tagRules: [],
    enableLinkPreview: true,
    enableReverseGeocoding: false,
  })
  api.create.mockResolvedValue(memo({ id: 'new-memo' }))
  api.patch.mockResolvedValue(memo({ rev: 2 }))
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
})

describe('sealed memo composition', () => {
  it('creates an encrypted request without sending the plaintext body', async () => {
    const plaintext = 'top secret body #sealed-tag'
    api.create.mockImplementation(async (input: MemoCreateInput) => memo({
      id: 'new-memo',
      content: '',
      encrypted: true,
      contentCipher: input.contentCipher ?? '',
      tags: input.tags ?? [],
    }))
    view = renderElement(createElement(MemoComposer, {}))
    await flush()
    setEditorValue(view.container, plaintext)

    click(buttonLabelled(view.container, t('memos.cipher.seal')))
    await flush()
    await enterPassphrase('create passphrase')
    click(buttonNamed(t('memos.cipher.seal_confirm')))
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1))

    const input = api.create.mock.calls[0]![0] as MemoCreateInput
    expect(input.encrypted).toBe(true)
    expect(input.tags).toEqual(['sealed-tag'])
    expect(input.content).toBe('')
    expect(input.contentCipher!.startsWith('memoenc:v1:')).toBe(true)
    expect(JSON.stringify(input)).not.toContain(plaintext)
    expect(await openMemoBody('create passphrase', input.contentCipher!)).toBe(plaintext)
    expect(useMemoLock.getState().sessions['new-memo']).toBeDefined()
    expect(sessionStorage.getItem('inkstone.memos.passphrase:user-1')).toBeNull()
  })

  it('re-seals an edited memo with its own key after another passphrase was used', async () => {
    const firstCipher = await seal('first passphrase', 'first body')
    const secondCipher = await seal('second passphrase', 'second body')
    await useMemoLock.getState().unlockWithPassphrase('memo-1', firstCipher, 'first passphrase', 30)
    await useMemoLock.getState().unlockWithPassphrase('memo-2', secondCipher, 'second passphrase', 30)
    const edited = 'edited first body #alpha'
    const firstMemo = memo({ encrypted: true, content: '', contentCipher: firstCipher })
    api.patch.mockImplementation(async (_id: string, input: MemoPatchInput) => ({
      ...firstMemo,
      rev: 2,
      content: '',
      contentCipher: input.contentCipher ?? firstCipher,
      tags: input.tags ?? [],
    }))
    view = renderElement(createElement(MemoComposer, { memo: firstMemo, initialContent: 'first body' }))
    await flush()
    setEditorValue(view.container, edited)
    click(buttonNamed(t('memos.composer.save')))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))

    const input = api.patch.mock.calls[0]![1] as MemoPatchInput
    expect(input.encrypted).toBe(true)
    expect(input).not.toHaveProperty('content')
    expect(input.tags).toEqual(['alpha'])
    expect(await openMemoBody('first passphrase', input.contentCipher!)).toBe(edited)
    await expect(openMemoBody('second passphrase', input.contentCipher!))
      .rejects.toThrow('The passphrase did not open this memo')
    expect(await openMemoBody('second passphrase', secondCipher)).toBe('second body')
  })

  it('does not patch a locked memo from a stale revealed draft', async () => {
    const cipher = await seal('first passphrase', 'first body')
    await useMemoLock.getState().unlockWithPassphrase('memo-1', cipher, 'first passphrase', 30)
    useMemoLock.getState().lock('memo-1')
    view = renderElement(createElement(MemoComposer, {
      memo: memo({ encrypted: true, content: '', contentCipher: cipher }),
      initialContent: 'first body',
    }))
    await flush()
    setEditorValue(view.container, 'edited while locked')
    click(buttonNamed(t('memos.composer.save')))
    await flush()

    expect(api.patch).not.toHaveBeenCalled()
    expect(view.container.textContent).toContain(t('memos.cipher.session_locked'))
    expect(useUi.getState().toasts.some((toast) => toast.title === t('memos.cipher.session_locked'))).toBe(true)
  })
})
