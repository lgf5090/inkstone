// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, setLocaleAsync } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { HelpApp } from '../src/client/features/imgbed/help/HelpApp'
import { HELP_TOPICS } from '../src/client/features/imgbed/help/topics'

let rendered: RenderedElement | null = null

beforeAll(async () => { await initI18n() }, 30_000)
beforeEach(async () => {
  await setLocaleAsync('en-US', false)
  window.history.replaceState({}, '', '/imgbed/help')
})
afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.unstubAllGlobals()
})

describe('public imgbed help app', () => {
  it('renders a public catalog with keyboard-reachable ordinary topic links and a semantic search field', () => {
    const fetchSpy = vi.fn(async () => { throw new Error('help must not request account data') })
    vi.stubGlobal('fetch', fetchSpy)
    rendered = renderElement(createElement(HelpApp))
    const links = [...rendered.container.querySelectorAll<HTMLAnchorElement>('main a[href^="/imgbed/help/"]')]
    expect(links).toHaveLength(HELP_TOPICS.length)
    expect(rendered.container.querySelector('h1')?.textContent).toBe('Help center')
    expect(rendered.container.querySelector('input[name="q"]')?.getAttribute('type')).toBe('search')
    expect(rendered.container.querySelector('form[role="search"]')?.getAttribute('method')).toBe('get')
    expect(rendered.container.querySelector('label[for="help-search"]')).not.toBeNull()
    for (const link of links) expect(link.tabIndex).toBeGreaterThanOrEqual(0)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('opens a shared topic deep link and renders its bilingual markdown through the shared body', () => {
    window.history.replaceState({}, '', '/imgbed/help/sharex')
    rendered = renderElement(createElement(HelpApp))
    expect(rendered.container.querySelector('h1')?.textContent).toBe('ShareX')
    const body = rendered.container.querySelector('.help-markdown')
    expect(body?.textContent).toContain('Scope and prerequisites')
    expect(body?.querySelector('table')).not.toBeNull()
    expect(rendered.container.querySelector('a[href="/imgbed/help/tokens"]')).not.toBeNull()
    expect(rendered.container.querySelector('a[href="/imgbed/settings"]')).not.toBeNull()
  })

  it('uses ?q= for local results while keeping the topic deep link intact', () => {
    window.history.replaceState({}, '', '/imgbed/help/sharex?q=Obsidian')
    rendered = renderElement(createElement(HelpApp))
    const results = rendered.container.querySelector('#help-results')?.closest('section')
    expect(results?.textContent).toContain('2 topics found')
    expect(results?.querySelector('a[href="/imgbed/help/obsidian"]')).not.toBeNull()
    expect(rendered.container.querySelector('article h1')?.textContent).toBe('ShareX')
    expect(rendered.container.querySelector<HTMLInputElement>('input[name="q"]')?.value).toBe('Obsidian')
  })

  it('shows a recoverable empty state for an unmatched search', () => {
    window.history.replaceState({}, '', '/imgbed/help?q=no-such-help-term')
    rendered = renderElement(createElement(HelpApp))
    const results = rendered.container.querySelector('#help-results')?.closest('section')
    expect(results?.textContent).toContain('No matching topics')
    expect([...rendered.container.querySelectorAll('a[href="/imgbed/help"]')].some((link) => link.textContent === 'Clear search')).toBe(true)
  })

  it('renders Chinese registry content when the active locale is Chinese', async () => {
    await setLocaleAsync('zh-CN', false)
    window.history.replaceState({}, '', '/imgbed/help/public-gallery')
    rendered = renderElement(createElement(HelpApp))
    expect(rendered.container.querySelector('h1')?.textContent).toBe('公开画廊')
    expect(rendered.container.querySelector('.help-markdown')?.textContent).toContain('适用功能与前置条件')
  })

  it('shows a not-found state with a way back for an unknown slug', () => {
    window.history.replaceState({}, '', '/imgbed/help/not-a-topic')
    rendered = renderElement(createElement(HelpApp))
    expect(rendered.container.querySelector('#help-not-found')?.textContent).toBe('Help topic not found')
    expect(rendered.container.querySelector('a[href="/imgbed/help"]')).not.toBeNull()
  })
})
