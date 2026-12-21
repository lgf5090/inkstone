// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MEMO_PREFERENCES_DEFAULTS } from '@shared/memos/constants'
import type { Memo, MemoAttachment, MemoLocation } from '@shared/memos/types'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { useUi } from '../../../store/ui'
import { MEMO_QUERY_DEFAULTS, saveMemoDraft, useMemos } from '../state'
import { MemoComposer, memoComposerDraftScope } from './MemoComposer'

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

const BASE = Math.floor(new Date(2026, 0, 15, 12, 0, 0).getTime() / 1000)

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
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  }
}

function attachment(id: string, filename: string): MemoAttachment {
  return {
    id,
    filename,
    mime: 'text/plain',
    size: 4,
    width: null,
    height: null,
    url: `/api/memos/files/${id}`,
    thumbnailUrl: null,
    motion: null,
    mediaMetadata: null,
    createdAt: BASE,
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

async function chooseFiles(input: HTMLInputElement, files: File[]): Promise<void> {
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flush()
  await flush()
}

function buttonNamed(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent?.trim() === text)
  if (!found) throw new Error(`no button named ${text}`)
  return found
}

function buttonLabelled(container: HTMLElement, label: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!found) throw new Error(`no button labelled ${label}`)
  return found
}

function timeFieldTrigger(container: HTMLElement, index: number): HTMLButtonElement {
  const fields = container.querySelectorAll<HTMLSpanElement>('span.w-24')
  const trigger = fields[index]?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')
  if (!trigger) throw new Error(`no time field ${index}`)
  return trigger
}

function spin(trigger: HTMLButtonElement, direction: 'increase' | 'decrease', unit: string): void {
  const panel = trigger.parentElement?.querySelector<HTMLElement>('[role="dialog"]')
  const label = t(direction === 'increase' ? 'common.time_increase' : 'common.time_decrease', { unit })
  const button = panel?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!button) throw new Error(`no ${label} control`)
  click(button)
}

function openTimeEditor(container: HTMLElement): void {
  click(buttonLabelled(container, t('memos.composer.edit_time')))
}

beforeEach(async () => {
  await initI18n()
  localStorage.clear()
  useMemos.getState().reset()
  useMemos.setState({ items: [], status: 'ready', query: { ...MEMO_QUERY_DEFAULTS } })
  useUi.setState({ toasts: [] })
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
    transcriptionProviderId: null,
    transcriptionModel: null,
    transcriptionLanguage: '',
    transcriptionPrompt: '',
  })
  api.create.mockResolvedValue(memo({ id: 'new-memo', content: 'hello' }))
  api.patch.mockResolvedValue(memo())
  api.attachments.delete.mockResolvedValue({ ok: true })
})

afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
})

describe('the memo composer times', () => {
  it('reorders and removes attachments before patching the memo', async () => {
    const first = attachment('a'.repeat(26), 'first.txt')
    const second = attachment('b'.repeat(26), 'second.txt')
    view = renderElement(createElement(MemoComposer, { memo: memo({ attachments: [first, second] }) }))
    await flush()
    expect(view.container.querySelectorAll('[data-memo-composer-attachments] li')).toHaveLength(2)
    click(buttonLabelled(view.container, t('memos.composer.attachment_move_down')))
    click(buttonLabelled(view.container, t('memos.composer.attachment_remove')))
    click(buttonNamed(t('memos.composer.save')))
    await flush()
    expect(api.patch).toHaveBeenCalledWith('memo-1', expect.objectContaining({ attachmentIds: [first.id] }))
    expect(api.attachments.delete).toHaveBeenCalledWith(second.id)
  })

  it('keeps composer actions wrapping inside a narrow viewport', async () => {
    view = renderElement(createElement(MemoComposer, { initialContent: 'hello' }))
    await flush()

    const actions = view.container.querySelector<HTMLElement>('[data-memo-composer-actions]')
    expect(actions).not.toBeNull()
    expect(actions?.classList.contains('w-full')).toBe(true)
    expect(actions?.classList.contains('flex-wrap')).toBe(true)
    expect(actions?.classList.contains('sm:w-auto')).toBe(true)
    expect(actions?.contains(buttonNamed(t('memos.composer.save')))).toBe(true)
    expect(buttonNamed(t('memos.composer.save')).classList.contains('h-11')).toBe(true)
  })

  it('uploads edit-mode attachments unbound and discards them on cancel', async () => {
    const existing = attachment('a'.repeat(26), 'first.txt')
    const uploaded = attachment('c'.repeat(26), 'new.txt')
    api.attachments.upload.mockResolvedValue(uploaded)
    api.attachments.batchDelete.mockResolvedValue({ deleted: 1, freedBytes: 4 })
    const onCancel = vi.fn()
    view = renderElement(createElement(MemoComposer, { memo: memo({ attachments: [existing] }), onCancel }))
    await flush()

    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!
    await chooseFiles(input, [new File(['data'], 'new.txt', { type: 'text/plain' })])
    expect(api.attachments.upload).toHaveBeenCalledWith(
      expect.objectContaining({ memoId: null }),
      expect.anything(),
    )

    click(buttonNamed(t('memos.composer.cancel')))
    await flush()
    expect(api.attachments.batchDelete).toHaveBeenCalledWith([uploaded.id])
    expect(onCancel).toHaveBeenCalled()
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('binds edit-mode uploads on save and skips discard afterwards', async () => {
    const existing = attachment('a'.repeat(26), 'first.txt')
    const uploaded = attachment('c'.repeat(26), 'new.txt')
    api.attachments.upload.mockResolvedValue(uploaded)
    api.patch.mockResolvedValue(memo({ attachments: [existing, uploaded] }))
    view = renderElement(createElement(MemoComposer, { memo: memo({ attachments: [existing] }) }))
    await flush()

    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!
    await chooseFiles(input, [new File(['data'], 'new.txt', { type: 'text/plain' })])
    click(buttonNamed(t('memos.composer.save')))
    await flush()
    expect(api.patch).toHaveBeenCalledWith('memo-1', expect.objectContaining({ attachmentIds: [existing.id, uploaded.id] }))

    act(() => { view?.unmount() })
    view = null
    await flush()
    expect(api.attachments.batchDelete).not.toHaveBeenCalled()
  })

  it('deletes a freshly uploaded edit-mode attachment as soon as it is removed', async () => {
    const uploaded = attachment('c'.repeat(26), 'new.txt')
    api.attachments.upload.mockResolvedValue(uploaded)
    view = renderElement(createElement(MemoComposer, { memo: memo() }))
    await flush()

    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!
    await chooseFiles(input, [new File(['data'], 'new.txt', { type: 'text/plain' })])
    click(buttonLabelled(view.container, t('memos.composer.attachment_remove')))
    await flush()
    expect(api.attachments.delete).toHaveBeenCalledWith(uploaded.id)

    act(() => { view?.unmount() })
    view = null
    await flush()
    expect(api.attachments.batchDelete).not.toHaveBeenCalled()
  })

  it('uses the configured default visibility for a new memo', async () => {
    api.preferences.get.mockResolvedValue({ ...MEMO_PREFERENCES_DEFAULTS, defaultVisibility: 'public' })
    view = renderElement(createElement(MemoComposer, { initialContent: 'hello' }))
    await flush()
    const visibility = view.container.querySelector<HTMLSelectElement>('select[aria-label="' + t('memos.composer.visibility') + '"]')
    expect(visibility?.value).toBe('public')
    click(buttonNamed(t('memos.composer.save')))
    await flush()
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ content: 'hello', visibility: 'public' }))
  })

  it('creates a memo with both times, syncing updatedAt until it is edited directly', async () => {
    saveMemoDraft('guest', memoComposerDraftScope(null), { content: 'hello', visibility: 'private' })
    view = renderElement(createElement(MemoComposer, { initialCreatedAt: BASE }))
    await flush()

    openTimeEditor(view.container)
    const created = timeFieldTrigger(view.container, 0)
    click(created)
    spin(created, 'increase', t('common.time_hour'))
    click(created)

    const updated = timeFieldTrigger(view.container, 1)
    click(updated)
    spin(updated, 'increase', t('common.time_minute'))
    click(updated)

    click(created)
    spin(created, 'increase', t('common.time_hour'))
    click(created)

    click(buttonNamed(t('memos.composer.save')))
    await flush()

    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
      content: 'hello',
      createdAt: BASE + 2 * 3600,
      updatedAt: BASE + 3600 + 60,
    }))
  })

  it('patches an edited memo updatedAt without touching createdAt', async () => {
    view = renderElement(createElement(MemoComposer, { memo: memo() }))
    await flush()

    openTimeEditor(view.container)
    const updated = timeFieldTrigger(view.container, 1)
    click(updated)
    spin(updated, 'increase', t('common.time_hour'))
    click(updated)
    click(buttonNamed(t('memos.composer.save')))
    await flush()

    expect(api.patch).toHaveBeenCalledWith('memo-1', expect.objectContaining({
      rev: 1,
      content: 'first memo',
      updatedAt: BASE + 3600,
    }))
    const input = api.patch.mock.calls[0]![1] as Record<string, unknown>
    expect(input).not.toHaveProperty('createdAt')
  })

  it('does not sync updatedAt when editing an existing memo createdAt', async () => {
    view = renderElement(createElement(MemoComposer, { memo: memo() }))
    await flush()

    openTimeEditor(view.container)
    const created = timeFieldTrigger(view.container, 0)
    click(created)
    spin(created, 'increase', t('common.time_hour'))
    click(created)
    click(buttonNamed(t('memos.composer.save')))
    await flush()

    expect(api.patch).toHaveBeenCalledWith('memo-1', expect.objectContaining({
      rev: 1,
      createdAt: BASE + 3600,
    }))
    const input = api.patch.mock.calls[0]![1] as Record<string, unknown>
    expect(input).not.toHaveProperty('updatedAt')
  })

  it('prefers initialLocation over the restored draft location', async () => {
    const draftLocation: MemoLocation = { placeholder: 'Draft place', latitude: 1, longitude: 2 }
    const initialLocation: MemoLocation = { placeholder: 'Map place', latitude: 3, longitude: 4 }
    saveMemoDraft('guest', memoComposerDraftScope(null), {
      content: 'hello',
      visibility: 'private',
      location: draftLocation,
    })
    view = renderElement(createElement(MemoComposer, { initialLocation }))
    await flush()

    click(buttonNamed(t('memos.composer.save')))
    await flush()

    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
      content: 'hello',
      location: initialLocation,
    }))
  })
})
