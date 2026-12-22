import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { emptyLibrary, newFeed, type RssEntry } from '@shared/rss/model'
import { initI18n, t } from '../../lib/i18n'
import { renderElement } from '../../lib/test-render'

const mocks = vi.hoisted(() => ({
  prompt: vi.fn(),
  abort: vi.fn(),
  runExcerptAi: vi.fn(),
}))

vi.mock('../../components/overlay', () => ({ prompt: mocks.prompt }))
vi.mock('./ai', () => ({ runExcerptAi: mocks.runExcerptAi }))
vi.mock('./notes', () => ({ appendToDailyNote: vi.fn(), saveArticleAsNote: vi.fn() }))
vi.mock('../chat/assistant-store', () => ({
  useAssistant: { getState: () => ({ bootstrap: async () => {}, settings: { activeModelId: 'model' } }) },
}))
vi.mock('../../store/session', () => {
  const state = { settings: { rss: { aiEnabled: true, aiLanguage: 'source', dailyNoteTitle: 'YYYY-MM-DD' } } }
  return {
    useSession: Object.assign(
      (selector: (value: typeof state) => unknown) => selector(state),
      { getState: () => state },
    ),
  }
})

import { useRss } from './store'
import { DEFAULT_VIEW } from './rss-store-support'
import { ExcerptPopup } from './ExcerptPopup'

const feed = newFeed('f1', 'https://example.com/feed.xml', 'Example', 0)
const entry: RssEntry = {
  id: 'e1', feedId: 'f1', title: 'Article', link: 'https://example.com/1', author: '',
  publishedTs: 1, summary: 'Summary', content: '<p>Article body</p>', imageUrl: '', audioUrl: '',
}

beforeAll(async () => { await initI18n() })

afterEach(() => {
  useRss.getState().reset()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  mocks.prompt.mockReset()
  mocks.runExcerptAi.mockReset()
  mocks.abort.mockReset()
})

describe('ExcerptPopup answer card', () => {
  it('is modal, focuses its first button, clamps to the viewport and returns focus on Escape', async () => {
    useRss.setState({
      library: { ...emptyLibrary(), feeds: [feed] },
      articles: { f1: [entry] },
      view: () => ({ ...DEFAULT_VIEW, entryId: entry.id }),
    })
    const root = document.createElement('div')
    root.tabIndex = -1
    root.textContent = 'Selectable excerpt text'
    document.body.appendChild(root)
    const range = document.createRange()
    range.selectNodeContents(root)
    range.getBoundingClientRect = () => ({
      top: window.innerHeight - 40, left: 20, bottom: window.innerHeight - 20, right: 200,
      width: 180, height: 20, x: 20, y: window.innerHeight - 40, toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(window, 'getSelection').mockReturnValue({
      rangeCount: 1,
      getRangeAt: () => range,
      toString: () => 'Selectable excerpt text',
    } as unknown as Selection)
    mocks.prompt.mockResolvedValue('Why does this matter?')
    mocks.runExcerptAi.mockReturnValue({ promise: new Promise<string>(() => {}), abort: mocks.abort })
    const rendered = renderElement(createElement(ExcerptPopup, { rootRef: { current: root } }))
    act(() => { document.dispatchEvent(new Event('selectionchange')) })
    const askButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.getAttribute('aria-label') === t('rss.excerpt_ask'))
    expect(askButton).toBeTruthy()
    await act(async () => {
      askButton!.click()
      for (let index = 0; index < 6; index += 1) await Promise.resolve()
    })
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    expect(document.activeElement).toBe(dialog!.querySelector('button'))
    expect(parseFloat(dialog!.style.top)).toBeLessThanOrEqual(window.innerHeight - 8)
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(root)
    rendered.unmount()
  })
})