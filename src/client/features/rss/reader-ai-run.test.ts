/**
 * An answer in flight belongs to the article, not to the scroll position.
 *
 * The reader stores its scroll position once per animation frame, and the effect that resets the
 * pane when the article changes used to depend on that stored position. Scrolling therefore
 * cancelled the model call, dropped the answer pane and undid "show images" — on every frame.
 * These tests drive the rendered reader through a scroll while an answer is pending, through
 * stopping the answer, and through leaving the article.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, mergeSettings } from '@shared/constants'
import { channelKey, type RssChannel } from '@shared/rss/reading'
import { emptyLibrary, type RssEntry, type RssFeed } from '@shared/rss/model'
import { initI18n, t } from '../../lib/i18n'
import { useSession } from '../../store/session'
import { useRss } from './store'
import { RssReader } from './RssReader'

const aiMock = vi.hoisted(() => ({ runArticleAi: vi.fn() }))

vi.mock('./ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ai')>()
  return {
    ...actual,
    runArticleAi: (...args: unknown[]) => aiMock.runArticleAi(...args),
  }
})

vi.mock('../chat/assistant-store', () => ({
  useAssistant: {
    getState: () => ({ bootstrap: () => Promise.resolve(), settings: { activeModelId: 'model-1' } }),
  },
}))

vi.mock('../../lib/db', () => ({
  localDb: {
    loadRssCacheIndex: () => Promise.resolve(null),
    persistRssCacheIndex: () => Promise.resolve(),
    loadRssResults: () => Promise.resolve(null),
    saveRssResults: () => Promise.resolve(),
    loadRssArticles: () => Promise.resolve(null),
    saveRssArticles: () => Promise.resolve(),
    dropRssArticles: () => Promise.resolve(),
    loadRssAi: () => Promise.resolve(null),
    saveRssAi: () => Promise.resolve(),
  },
}))

const FEED_ID = 'feed-1'
const CHANNEL: RssChannel = { kind: 'feed', feedId: FEED_ID }

const feed: RssFeed = {
  id: FEED_ID, url: 'https://example.com/feed.xml', title: 'Example feed',
  siteUrl: 'https://example.com', imageUrl: '', groupId: '', tags: [], order: 0,
  updatedAt: 1, lastAttemptAt: 1, error: '', errorCount: 0, lastErrorAt: 0, etag: '', lastModified: '', paused: false, pinned: false, titleLocked: false,
}

function entryFor(id: string): RssEntry {
  return {
    id, feedId: FEED_ID, title: `Article ${id}`, link: `https://example.com/${id}`, author: 'Author',
    publishedTs: 1_700_000_000_000, summary: 'A summary', content: '<p>One paragraph of body.</p>', imageUrl: 'https://example.com/cover.jpg', audioUrl: '',
  }
}

interface ControlledRun {
  resolve: (text: string) => void
  reject: (error: unknown) => void
  abort: ReturnType<typeof vi.fn>
  emit: (text: string) => void
}

/** A model call that stays pending until the test settles it, and rejects like a real abort. */
function controlledRun(): ControlledRun {
  let resolve!: (text: string) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<string>((res, rej) => { resolve = res; reject = rej })
  const run: ControlledRun = {
    resolve,
    reject,
    abort: vi.fn(() => reject(new DOMException('The operation was aborted.', 'AbortError'))),
    emit: () => {},
  }
  aiMock.runArticleAi.mockImplementation((_entry: RssEntry, _feed: RssFeed | undefined, _kind: string, _language: string, onChunk: (text: string) => void) => {
    run.emit = onChunk
    return { promise, abort: run.abort }
  })
  return run
}

const originalRss = useRss.getState()
const originalSession = useSession.getState()
let root: Root
let container: HTMLDivElement
let queuedFrames: Map<number, FrameRequestCallback>
let nextFrameId: number

function flushFrames(): void {
  const frames = [...queuedFrames.values()]
  queuedFrames.clear()
  for (const frame of frames) frame(16)
}

function buttonNamed(label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.getAttribute('aria-label') === label || node.textContent?.trim() === label)
}

async function mount(items: RssEntry[]): Promise<void> {
  useSession.setState({ settings: mergeSettings({ rss: { ...DEFAULT_SETTINGS.rss, aiEnabled: true, images: 'off' } }) })
  useRss.setState({
    ...originalRss,
    status: 'ready',
    library: { ...emptyLibrary(), feeds: [feed] },
    articles: { [FEED_ID]: items },
    fetchedAt: { [FEED_ID]: Date.now() },
    channel: CHANNEL,
    views: { [channelKey(CHANNEL)]: { entryId: items[0].id, filter: 'all', query: '', sort: 'newest', version: 'original', platform: 'all', listTop: 0, readerTop: 0 } },
    results: {},
  })
  await act(async () => { root.render(createElement(RssReader)) })
}

/** Press the toolbar's summarise button and let the bootstrap microtask run. */
async function askForSummary(): Promise<void> {
  const ask = buttonNamed(t('rss.ai.summarise'))
  if (!ask) throw new Error('the reader offers no summary button')
  await act(async () => {
    ask.click()
    await Promise.resolve()
  })
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  queuedFrames = new Map()
  nextFrameId = 1
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrameId++
    queuedFrames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { queuedFrames.delete(id) })
  await initI18n()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  useRss.getState().reset()
  useRss.setState(originalRss)
  useSession.setState(originalSession)
  vi.unstubAllGlobals()
  aiMock.runArticleAi.mockReset()
})

describe('an answer in flight and the scroll position', () => {
  it('keeps the answer, the run and the shown images while the article scrolls', async () => {
    const run = controlledRun()
    const item = entryFor('scrolling')
    await mount([item])

    // Images start hidden by the setting; the reader asks for them on this article.
    const showImages = buttonNamed(t('rss.show_images'))
    expect(showImages, 'images are off until asked for').toBeTruthy()
    await act(async () => { showImages!.click() })
    expect(buttonNamed(t('rss.show_images'))).toBeUndefined()

    await askForSummary()
    expect(aiMock.runArticleAi).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-rss-version="summary"]')).toBeTruthy()
    expect(buttonNamed(t('rss.ai.stop'))).toBeTruthy()

    const host = container.querySelector<HTMLElement>('.rss-scroll')
    expect(host, 'the reader has a scroll host').toBeTruthy()
    const views = useRss.getState().views
    let viewUpdates = 0
    const unsubscribe = useRss.subscribe(() => { viewUpdates++ })
    try {
      await act(async () => {
        host!.scrollTop = 240
        host!.dispatchEvent(new Event('scroll'))
        flushFrames()
        await new Promise(resolve => setTimeout(resolve, 300))
      })
      expect(viewUpdates, 'scrolling does not publish a store update').toBe(0)
      expect(useRss.getState().views, 'the reactive view record is untouched').toBe(views)
    }
    finally { unsubscribe() }
    expect(useRss.getState().view().readerTop, 'the scroll is stored for the article').toBe(240)
    expect(run.abort, 'scrolling does not cancel the answer').not.toHaveBeenCalled()
    expect(buttonNamed(t('rss.ai.stop')), 'the answer pane is still the same run').toBeTruthy()
    expect(buttonNamed(t('rss.show_images')), 'the shown images stay shown').toBeUndefined()

    await act(async () => {
      run.resolve('A settled summary')
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.textContent).toContain('A settled summary')
    expect(container.textContent).not.toContain(t('rss.ai.thinking'))
  })

  it('cancels the run and drops the pane when the reader moves to another article', async () => {
    const run = controlledRun()
    await mount([entryFor('first'), entryFor('second')])
    await askForSummary()

    await act(async () => {
      useRss.getState().openEntry('second')
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(run.abort).toHaveBeenCalledTimes(1)
    const body = container.querySelector('[data-rss-version="summary"]')
    expect(body?.textContent).toContain(t('rss.version_not_yet'))
    expect(body?.textContent).not.toContain('aborted')
    expect(buttonNamed(t('rss.ai.stop'))).toBeUndefined()
  })

  it('settles the pane when the reader stops the answer instead of reporting a failure', async () => {
    const run = controlledRun()
    await mount([entryFor('stopping')])
    await askForSummary()
    await act(async () => {
      run.emit('Half an answer')
      await Promise.resolve()
    })
    expect(container.textContent).toContain('Half an answer')

    const stop = buttonNamed(t('rss.ai.stop'))
    expect(stop).toBeTruthy()
    await act(async () => {
      stop!.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(run.abort).toHaveBeenCalledTimes(1)
    expect(buttonNamed(t('rss.ai.stop'))).toBeUndefined()
    expect(buttonNamed(t('rss.ai.summarise')), 'the pane offers to ask again').toBeTruthy()
    expect(container.textContent).not.toContain('aborted')
  })
})