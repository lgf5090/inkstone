import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, setLocaleAsync, t } from '../src/client/lib/i18n'
import { ApiError } from '../src/client/lib/api'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { inknoteApi } from '../src/client/features/inknote/api'
import { LibraryPanel } from '../src/client/features/inknote/library/LibraryPanel'
import { RecordingPanel } from '../src/client/features/inknote/tools/RecordingPanel'
import { useInknoteStore } from '../src/client/features/inknote/store'
import { DEFAULT_INKNOTE_SETTINGS } from '../src/shared/inknote/constants'

let view: RenderedElement | null = null

beforeAll(async () => {
  await initI18n()
})

beforeEach(async () => {
  await setLocaleAsync('zh-CN')
  useInknoteStore.setState({
    library: {
      subjects: [{ id: 'subject', name: '项目', position: 0 }],
      notebooks: [{ id: 'notebook', subjectId: 'subject', name: '笔记本', coverColor: '', emoji: '', position: 0 }],
      notes: [],
      settings: { ...DEFAULT_INKNOTE_SETTINGS },
      templates: [],
    },
    note: null,
    pages: [],
    activePageId: null,
    tabs: [],
    drafts: {},
    conflicts: {},
  })
})

afterEach(() => {
  view?.unmount()
  view = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('inknote failure states', () => {
  it('keeps upload HTTP and network errors typed', async () => {
    const file = new File(['x'], 'x.txt', { type: 'text/plain' })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'bad_request', message: 'bad file' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })))
    await expect(inknoteApi.uploadAsset(file, 'attachment')).rejects.toMatchObject({ status: 400, code: 'bad_request' })

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
    await expect(inknoteApi.uploadAsset(file, 'attachment')).rejects.toBeInstanceOf(ApiError)
    await expect(inknoteApi.uploadAsset(file, 'attachment')).rejects.toMatchObject({ status: 0, code: 'offline' })
  })

  it('shows a search failure and retries instead of rendering no results', async () => {
    vi.useFakeTimers()
    const search = vi.spyOn(inknoteApi, 'search')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ results: [{ noteId: 'note', notebookId: 'notebook', pageIndex: 0, title: 'Found', titleMatch: true, snippet: '', subjectName: '项目', notebookName: '笔记本' }], total: 1 })
    view = renderElement(createElement(LibraryPanel, { selectedNotebookId: 'notebook', onSelectNotebook() {} }))
    const input = view.container.querySelector<HTMLInputElement>('input[aria-label="搜索全部手写笔记"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'needle')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(200)
    })
    await act(async () => { await Promise.resolve() })
    expect(view.container.textContent).toContain(t('inknote.load_failed'))
    expect(view.container.textContent).not.toContain(t('inknote.no_results'))

    const retry = Array.from(view.container.querySelectorAll('button')).find((button) => button.textContent === t('inknote.retry'))!
    act(() => retry.click())
    await act(async () => { vi.advanceTimersByTime(200); await Promise.resolve() })
    expect(search).toHaveBeenCalledTimes(2)
    expect(view.container.textContent).toContain('Found')
  })

  it('shows a recording load failure and retries instead of rendering empty', async () => {
    const recordings = vi.spyOn(inknoteApi, 'recordings')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ recordings: [] })
    view = renderElement(createElement(RecordingPanel, { open: true, noteId: 'note', onClose() {}, getEngine: () => null, onPage() {} }))
    await act(async () => { await Promise.resolve() })
    expect(document.body.textContent).toContain(t('inknote.load_failed'))
    expect(document.body.textContent).not.toContain(t('inknote.recording.empty'))

    const retry = Array.from(document.body.querySelectorAll('button')).find((button) => button.textContent === t('inknote.retry'))!
    await act(async () => { retry.click(); await Promise.resolve() })
    expect(recordings).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain(t('inknote.recording.empty'))
  })
})
