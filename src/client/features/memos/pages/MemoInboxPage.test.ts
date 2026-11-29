// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Memo } from '@shared/memos/types'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { bump } from '../events'
import { MemoInboxPage } from './MemoInboxPage'

const api = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock('../api', () => ({ memosApi: api }))

function comment(id: string): Memo {
  return {
    id, content: id, title: '', snippet: '', tags: [], visibility: 'private', state: 'normal', pinned: false,
    spaceId: null, parentId: 'parent', location: null,
    properties: { hasLink: false, hasCode: false, hasTaskList: false, hasIncompleteTasks: false, hasLocation: false },
    attachments: [], reactions: [], relations: [], commentCount: 0, rev: 1, encrypted: false, contentCipher: '',
    createdAt: 1, updatedAt: 1,
  }
}

let view: RenderedElement | null = null
async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

beforeAll(async () => { await initI18n() })
beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { act(() => { view?.unmount() }); view = null; document.body.innerHTML = '' })

describe('memo inbox pagination', () => {
  it('clears loaded pages and the old cursor when the list revision changes', async () => {
    api.list
      .mockResolvedValueOnce({ items: [comment('first')], nextCursor: 'old-cursor' })
      .mockResolvedValueOnce({ items: [comment('second')], nextCursor: null })
      .mockResolvedValueOnce({ items: [comment('fresh')], nextCursor: null })
    view = renderElement(createElement(MemoInboxPage))
    await flush()
    const loadMore = [...view.container.querySelectorAll('button')]
      .find((button) => button.textContent?.includes(t('memos.inbox.load_more')))
    expect(loadMore).toBeDefined()
    act(() => { loadMore!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
    await flush()
    expect(view.container.textContent).toContain('second')

    act(() => { bump('list') })
    await flush()

    expect(view.container.textContent).toContain('fresh')
    expect(view.container.textContent).not.toContain('second')
    expect([...view.container.querySelectorAll('button')]
      .some((button) => button.textContent?.includes(t('memos.inbox.load_more')))).toBe(false)
    expect(api.list.mock.calls[2]?.[0]).not.toHaveProperty('cursor')
  })
})
