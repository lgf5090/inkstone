import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InknotePublicShareResponse } from '@shared/inknote/api'
import { emptyPageContent } from '@shared/inknote/parse'
import { ApiError } from '../../lib/api'
import { initI18n, t } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import { InknoteSharePage } from './InknoteSharePage'

const mocks = vi.hoisted(() => ({ request: vi.fn(), prompt: vi.fn() }))
vi.mock('../../lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/api')>(),
  request: mocks.request,
}))
vi.mock('../../components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../components/overlay')>(),
  prompt: mocks.prompt,
}))
vi.mock('./engine/renderer', () => ({
  renderPageToCanvas: () => {
    const canvas = document.createElement('canvas')
    canvas.width = 10
    canvas.height = 10
    return canvas
  },
}))

function response(role: 'view' | 'edit' = 'view'): InknotePublicShareResponse {
  return {
    share: { id: 'share', noteId: 'note', role, expiresAt: null, createdAt: 1 },
    note: {
      id: 'note', notebookId: 'book', title: 'Shared note', pageCount: 1, contentBytes: 10,
      pageWidth: 816, pageHeight: 1056, contentWidth: 816, contentHeight: 1056,
      paper: { style: 'line', color: 'white', spacing: 'normal' }, colorTag: null, pinned: false,
      coverAssetId: null, coverUrl: null, rev: 1, createdAt: 1, updatedAt: 1, deletedAt: null,
    },
    pages: [{ id: 'page', position: 0, rev: 1, updatedAt: 1, content: emptyPageContent() }],
  }
}

let view: RenderedElement

beforeAll(async () => { await import('./engine/renderer') })
beforeEach(async () => {
  vi.clearAllMocks()
  await initI18n()
  mocks.request.mockResolvedValue(response())
})
afterEach(() => { view?.unmount() })

async function mount(): Promise<void> {
  await act(async () => { view = renderElement(createElement(InknoteSharePage, { token: 'token' })) })
}

describe('Inknote public share page', () => {
  it('renders a view share without editing controls', async () => {
    await mount()
    expect(view.container.textContent).toContain('Shared note')
    expect(view.container.textContent).toContain(t('inknote.share.view'))
    expect(view.container.textContent).not.toContain(t('inknote.share.add_text'))
  })

  it('appends text and saves an edit share through the token route', async () => {
    mocks.request.mockImplementation(async (_path: string, options?: { method?: string }) => {
      if (options?.method === 'PUT') return { rev: 2, updatedAt: 2, dropped: 0, searchText: 'hello' }
      return response('edit')
    })
    mocks.prompt.mockResolvedValue('hello')
    await mount()
    const add = [...view.container.querySelectorAll('button')].find((button) => button.textContent === t('inknote.share.add_text'))!
    await act(async () => { add.click() })
    const save = [...view.container.querySelectorAll('button')].find((button) => button.textContent === t('inknote.share.save'))!
    await act(async () => { save.click() })
    expect(mocks.prompt).toHaveBeenCalledOnce()
    expect(mocks.request).toHaveBeenCalledWith('/api/inknote/public/shares/token/pages/page', expect.objectContaining({ method: 'PUT' }))
    const body = mocks.request.mock.calls.find((call) => call[1]?.method === 'PUT')![1].body
    expect(body.content).toContain('hello')
    expect(body.baseRev).toBe(1)
  })

  it('keeps a conflict visible and reloads the share', async () => {
    mocks.request.mockImplementation(async (_path: string, options?: { method?: string }) => {
      if (options?.method === 'PUT') throw new ApiError(409, 'conflict', 'Changed elsewhere')
      return response('edit')
    })
    await mount()
    const add = [...view.container.querySelectorAll('button')].find((button) => button.textContent === t('inknote.share.add_text'))!
    await act(async () => { add.click() })
    const save = [...view.container.querySelectorAll('button')].find((button) => button.textContent === t('inknote.share.save'))!
    await act(async () => { save.click() })
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(t('inknote.share.conflict'))
    const reload = [...view.container.querySelectorAll('button')].find((button) => button.textContent === t('inknote.share.reload'))!
    await act(async () => { reload.click() })
    expect(mocks.request.mock.calls.filter((call) => call[1]?.method !== 'PUT')).toHaveLength(2)
  })
})
