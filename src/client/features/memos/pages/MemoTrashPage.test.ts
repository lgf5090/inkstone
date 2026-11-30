// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { MemoTrashPage } from './MemoTrashPage'

const api = vi.hoisted(() => ({
  trash: { list: vi.fn() },
  restore: vi.fn(),
  purge: vi.fn(),
}))
vi.mock('../api', () => ({ memosApi: api }))

let view: RenderedElement | null = null

async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  })
}

beforeAll(async () => { await initI18n() })
beforeEach(() => { vi.clearAllMocks() })
afterEach(() => {
  act(() => { view?.unmount() })
  view = null
  document.body.innerHTML = ''
})

describe('memo trash page', () => {
  it('restores a trashed memo and reloads the list', async () => {
    api.trash.list
      .mockResolvedValueOnce({
        items: [{
          id: 'memo-1',
          content: 'deleted body',
          snippet: 'deleted body',
          encrypted: false,
          deletedAt: 100,
          createdAt: 1,
          updatedAt: 2,
        }],
        nextCursor: null,
      })
      .mockResolvedValueOnce({ items: [], nextCursor: null })
    api.restore.mockResolvedValue({ id: 'memo-1' })
    view = renderElement(createElement(MemoTrashPage))
    await flush()
    expect(view.container.textContent).toContain('deleted body')
    const restore = [...view.container.querySelectorAll('button')]
      .find((button) => button.textContent?.includes(t('memos.card.restore')))
    expect(restore).toBeDefined()
    click(restore!)
    await flush()
    expect(api.restore).toHaveBeenCalledWith('memo-1')
    expect(api.trash.list).toHaveBeenCalledTimes(2)
    expect(view.container.textContent).toContain(t('memos.trash.empty_title'))
  })
})
